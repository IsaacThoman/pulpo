import { useId, useState } from 'react'
import { secureRandomInteger, type DiceSpec } from './dev-tools'

type DiceProps = { dice: DiceSpec; onSearchWeb?: () => void; random?: typeof secureRandomInteger }

export function DiceAnswer(props: DiceProps) {
  return <DiceControls key={JSON.stringify(props.dice)} {...props} />
}

function DiceControls({ dice, onSearchWeb, random = secureRandomInteger }: DiceProps) {
  const titleId = useId()
  const roll = () => dice.kind === 'dice'
    ? Array.from({ length: dice.count }, () => random(1, dice.sides))
    : [random(dice.min, dice.max)]
  const [round, setRound] = useState(() => ({ values: roll(), key: 0 }))
  const modifier = dice.kind === 'dice' ? dice.modifier : 0
  const total = round.values.reduce((sum, value) => sum + value, modifier)
  const modifierText = modifier === 0 ? '' : modifier > 0 ? ` + ${modifier}` : ` − ${Math.abs(modifier)}`
  return <section className="answer" aria-labelledby={titleId}>
    <h2 id={titleId}>{dice.kind === 'dice' ? `Roll ${dice.count}d${dice.sides}${modifierText}` : 'Random number'}</h2>
    <output aria-live="polite" aria-atomic="true" aria-label="Result" style={{ display: 'block', marginBlock: '.4rem' }}>
      <span key={round.key}>
        {dice.kind === 'dice' && <span>{round.values.join(' + ')}{modifierText} = </span>}
        <strong style={{ fontSize: '1.65rem', fontVariantNumeric: 'tabular-nums' }}>{total}</strong>
      </span>
    </output>
    {dice.kind === 'random' && <p>{dice.min} to {dice.max}</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
      <button className="secondary-button" type="button" onClick={() => {
        const values = roll()
        setRound(previous => ({ values, key: previous.key + 1 }))
      }}>{dice.kind === 'dice' ? 'Roll again' : 'Generate again'}</button>
      {onSearchWeb && <button className="text-button" type="button" onClick={onSearchWeb}>Search the web</button>}
    </div>
  </section>
}
