const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const revealEls = document.querySelectorAll('.reveal')

if (reduceMotion) {
  revealEls.forEach((el) => el.classList.add('in'))
} else {
  const revealVisible = () => {
    const limit = window.innerHeight * 0.94
    revealEls.forEach((el) => {
      if (el.classList.contains('in')) return
      if (el.getBoundingClientRect().top < limit) el.classList.add('in')
    })
  }
  revealVisible()
  window.addEventListener('scroll', revealVisible, { passive: true })
  window.addEventListener('resize', revealVisible)
}

if (!reduceMotion) {
  document.querySelectorAll('.feature, .step, .release-card, .download-panel').forEach((el) => {
    el.addEventListener('pointermove', (event) => {
      const rect = el.getBoundingClientRect()
      el.style.setProperty('--mx', (event.clientX - rect.left) + 'px')
      el.style.setProperty('--my', (event.clientY - rect.top) + 'px')
    })
  })

  const hero = document.querySelector('.hero')
  const appWin = document.querySelector('.app-win')
  const pauseOffscreen = () => hero.classList.toggle('is-off', hero.getBoundingClientRect().bottom <= 0)
  pauseOffscreen()
  window.addEventListener('scroll', pauseOffscreen, { passive: true })
  window.addEventListener('resize', pauseOffscreen)
  hero.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return
    const rect = hero.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width - 0.5
    const y = (event.clientY - rect.top) / rect.height - 0.5
    appWin.style.setProperty('--ry', (x * 5).toFixed(2) + 'deg')
    appWin.style.setProperty('--rx', (-y * 4).toFixed(2) + 'deg')
  })
  hero.addEventListener('pointerleave', () => {
    appWin.style.setProperty('--ry', '0deg')
    appWin.style.setProperty('--rx', '0deg')
  })
}
