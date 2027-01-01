import { KIND_LABEL, RELEASES, formatDate } from '../lib/changelog'

export default function Changelog() {
  return (
    <div className="changelog-list">
      {RELEASES.map((release) => (
        <section className="release" key={release.version}>
          <div className="release-head">
            <h2 className="release-version">{release.version}</h2>
            <span className="release-date">{formatDate(release.date)}</span>
          </div>
          {release.groups.map((group) => (
            <div className="release-group" key={group.kind}>
              <span className={`release-kind kind-${group.kind}`}>{KIND_LABEL[group.kind]}</span>
              <ul>
                {group.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
