export const NOISE_COLUMNS = 32
export const NOISE_ROWS = 18
const TILES = NOISE_COLUMNS * NOISE_ROWS
const MIN_DETAIL = 0.5
const MIN_CHANGE = 20
const MIN_TILES = 96
const MIN_NEIGHBORS = 3
const HOLD_MS = 100
const BLUR_LEVEL = 4
const SLOW_MS = 8
const SLOW_FRAMES = 60

export type NoiseState = { until: Float64Array; previous: Uint8Array | null }

export type NoiseFilter = {
  apply: (frame: VideoFrame, now: number) => VideoFrame | null
  close: () => void
}

export function createNoiseState(): NoiseState {
  return { until: new Float64Array(TILES), previous: null }
}

export function markNoise(samples: Uint8Array, state: NoiseState, now: number): Uint8Array | null {
  const mask = new Uint8Array(TILES)
  const offset = TILES * 4
  let marked = 0
  for (let tile = 0; tile < TILES; tile += 1) {
    let change = 0
    if (state.previous) {
      for (let point = 0; point < 4; point += 1) {
        const index = tile * 4 + point
        change += Math.abs(samples[offset + index] - state.previous[index])
      }
    }
    change /= 4
    const held = state.until[tile] > 0
    if (samples[tile * 4] / 255 <= MIN_DETAIL) {
      if (state.until[tile] <= now) state.until[tile] = 0
    } else if (change > MIN_CHANGE || (held && change < 1)) {
      state.until[tile] = now + HOLD_MS
    } else if (state.until[tile] <= now) {
      state.until[tile] = 0
    }
  }
  state.previous = samples.slice(offset, offset * 2)
  for (let tile = 0; tile < TILES; tile += 1) {
    if (state.until[tile] > now && noisyNeighbors(state, tile, now) >= MIN_NEIGHBORS) {
      mask[tile] = 255
      marked += 1
    }
  }
  return marked >= MIN_TILES ? mask : null
}

function noisyNeighbors(state: NoiseState, tile: number, now: number): number {
  const column = tile % NOISE_COLUMNS
  const row = Math.floor(tile / NOISE_COLUMNS)
  let count = 0
  for (let y = Math.max(0, row - 1); y <= Math.min(NOISE_ROWS - 1, row + 1); y += 1) {
    for (let x = Math.max(0, column - 1); x <= Math.min(NOISE_COLUMNS - 1, column + 1); x += 1) {
      const other = y * NOISE_COLUMNS + x
      if (other !== tile && state.until[other] > now) count += 1
    }
  }
  return count
}

export function stepSlowFrames(count: number, elapsedMs: number): { count: number; stop: boolean } {
  const next = elapsedMs > SLOW_MS ? count + 1 : 0
  return { count: next, stop: next >= SLOW_FRAMES }
}

const VERTEX = `#version 300 es
in vec2 position;
out vec2 uv;
void main() {
  uv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`

const MEASURE = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec2 size;
out vec4 result;
float luma(ivec2 point) {
  vec3 color = texelFetch(image, clamp(point, ivec2(0), ivec2(size) - 1), 0).rgb;
  return dot(color, vec3(0.299, 0.587, 0.114));
}
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  bool points = cell.y >= ${NOISE_ROWS};
  if (points) cell.y -= ${NOISE_ROWS};
  vec2 tile = size / vec2(${NOISE_COLUMNS}.0, ${NOISE_ROWS}.0);
  vec2 origin = vec2(cell) * tile;
  if (points) {
    result = vec4(
      luma(ivec2(origin + tile * vec2(0.2, 0.3))),
      luma(ivec2(origin + tile * vec2(0.7, 0.2))),
      luma(ivec2(origin + tile * vec2(0.3, 0.8))),
      luma(ivec2(origin + tile * vec2(0.8, 0.7))));
    return;
  }
  float detail = 0.0;
  for (int x = 0; x < 8; x++) {
    for (int y = 0; y < 8; y++) {
      ivec2 point = ivec2(origin + tile * (vec2(x, y) + 0.5) / 8.0);
      float center = luma(point);
      float right = abs(center - luma(point + ivec2(3, 0)));
      float below = abs(center - luma(point + ivec2(0, 3)));
      if (max(right, below) > 0.12) detail += 1.0;
    }
  }
  result = vec4(detail / 64.0, 0.0, 0.0, 1.0);
}`

const SOFTEN = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform sampler2D mask;
in vec2 uv;
out vec4 result;
void main() {
  vec2 point = vec2(uv.x, 1.0 - uv.y);
  float amount = smoothstep(0.35, 0.75, texture(mask, point).r);
  vec3 sharp = textureLod(image, point, 0.0).rgb;
  vec3 soft = textureLod(image, point, ${BLUR_LEVEL}.0).rgb;
  result = vec4(mix(sharp, soft, amount), 1.0);
}`

function createProgram(gl: WebGL2RenderingContext, fragment: string): WebGLProgram {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) throw new Error('shader indisponível')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.bindAttribLocation(program, 0, 'position')
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'shader inválido')
  }
  return program
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

export function createNoiseFilter(): NoiseFilter | null {
  if (typeof OffscreenCanvas === 'undefined') return null
  const canvas = new OffscreenCanvas(NOISE_COLUMNS, NOISE_ROWS * 2)
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false })
  if (!gl) return null
  const close = () => gl.getExtension('WEBGL_lose_context')?.loseContext()
  let slowFrames = 0
  let stopped = false
  try {
    const measure = createProgram(gl, MEASURE)
    const soften = createProgram(gl, SOFTEN)
    const size = gl.getUniformLocation(measure, 'size')
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.useProgram(soften)
    gl.uniform1i(gl.getUniformLocation(soften, 'image'), 0)
    gl.uniform1i(gl.getUniformLocation(soften, 'mask'), 1)
    const target = createTexture(gl)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, NOISE_COLUMNS, NOISE_ROWS * 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
    const maskTexture = createTexture(gl)
    const image = createTexture(gl)
    const samples = new Uint8Array(TILES * 8)
    const state = createNoiseState()

    const apply = (frame: VideoFrame, now: number) => {
      const width = frame.displayWidth
      const height = frame.displayHeight
      if (!(width > 0) || !(height > 0) || stopped || gl.isContextLost()) return null
      const started = performance.now()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, image)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.viewport(0, 0, NOISE_COLUMNS, NOISE_ROWS * 2)
      gl.useProgram(measure)
      gl.uniform2f(size, width, height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.readPixels(0, 0, NOISE_COLUMNS, NOISE_ROWS * 2, gl.RGBA, gl.UNSIGNED_BYTE, samples)
      const pace = stepSlowFrames(slowFrames, performance.now() - started)
      slowFrames = pace.count
      if (pace.stop) {
        stopped = true
        close()
        return null
      }
      const mask = markNoise(samples, state, now)
      if (!mask) return null
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, maskTexture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NOISE_COLUMNS, NOISE_ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, mask)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, width, height)
      gl.useProgram(soften)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        duration: frame.duration ?? undefined,
        alpha: 'discard',
      })
    }
    return { apply, close }
  } catch {
    close()
    return null
  }
}
