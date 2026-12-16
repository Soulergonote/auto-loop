import { useEffect } from 'react'
import { PREVIEW_PR, PREVIEW_SHA } from '../config/env'

const REPO = 'https://github.com/Soulergonote/auto-loop'

/** A strip above everything on a pull request preview (/auto-loop/pr-N/), so it is never taken for the real site. */
export function PreviewBanner() {
  useEffect(() => {
    if (PREVIEW_PR) document.title = `[PR #${PREVIEW_PR}] ${document.title}`
  }, [])
  if (!PREVIEW_PR) return null
  return (
    <div className="preview-banner" role="status">
      <strong>APERÇU PR #{PREVIEW_PR}</strong>
      <span>
        Version de test, pas le site principal{PREVIEW_SHA ? ` (commit ${PREVIEW_SHA})` : ''}.{' '}
        <a href={`${REPO}/pull/${PREVIEW_PR}`} target="_blank" rel="noreferrer">
          Voir la PR
        </a>{' '}
        <a href="../">Site principal</a>
      </span>
    </div>
  )
}
