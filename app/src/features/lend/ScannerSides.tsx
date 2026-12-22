import { useEffect, useState, type ComponentProps } from 'react'
import { Segmented } from '../../ui/primitives'
import { Scanner } from '../scanner/Scanner'
import { LendScanner } from './LendScanner'
import { loadSide, saveSide, type ScannerSide } from './prefs'

/**
 * M18: the Scanner's two sides, « Boucler » (the loops) and « Prêter » (plain lending of stablecoins), with their own
 * address (#scanner/preter for the second) so a link or a reload lands on the same side.
 */
export function ScannerSides(props: ComponentProps<typeof Scanner>) {
  const [side, setSideState] = useState<ScannerSide>(() => loadSide())
  const setSide = (s: ScannerSide) => {
    setSideState(s)
    saveSide(s)
    // the loop side writes its own filters after #scanner once shown
    window.history.replaceState(null, '', s === 'lend' ? '#scanner/preter' : '#scanner')
  }
  useEffect(() => {
    if (side === 'lend' && !window.location.hash.startsWith('#scanner/preter')) window.history.replaceState(null, '', '#scanner/preter')
  }, [side])
  return (
    <>
      <div className="tabs scanner-sides">
        <Segmented
          value={side}
          onChange={setSide}
          options={[
            { value: 'loop', label: 'Boucler' },
            { value: 'lend', label: 'Prêter' },
          ]}
        />
      </div>
      {side === 'lend' ? <LendScanner /> : <Scanner {...props} />}
    </>
  )
}
