import { Volume2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { homeLocation, safeHttpUrl, searchPath } from './navigation'

interface DictionaryDefinition {
  definition: string
  example?: string
  synonyms?: string[]
  antonyms?: string[]
}

interface DictionaryMeaning {
  partOfSpeech: string
  definitions: DictionaryDefinition[]
  synonyms?: string[]
  antonyms?: string[]
}

export interface DictionaryEntry {
  word: string
  phonetic?: string
  audioUrl?: string
  etymology?: string
  origin?: string
  meanings: DictionaryMeaning[]
}

function WordLinks({ label, words, onQuery }: { label: string; words: string[]; onQuery?: (query: string) => void }) {
  if (!words.length) return null
  return (
    <div>
      <p><strong>{label}</strong></p>
      <ul className="result-sitelinks" aria-label={label}>
        {[...new Set(words)].map(word => <li key={word}>
          {onQuery ? <button className="secondary-button" type="button" onClick={() => onQuery(word)}>{word}</button>
            : <a className="secondary-button" href={searchPath({ ...homeLocation, query: word })}>{word}</a>}
        </li>)}
      </ul>
    </div>
  )
}

export function DictionaryAnswer({ entry, onQuery, onWeb }: {
  entry: DictionaryEntry
  onQuery?: (query: string) => void
  onWeb?: () => void
}) {
  const audio = useRef<HTMLAudioElement>(null)
  const [audioFailed, setAudioFailed] = useState(false)
  const pronunciation = safeHttpUrl(entry.audioUrl)
  const origin = entry.etymology || entry.origin
  return (
    <section className="answer weather-answer" aria-label={'Dictionary entry for ' + entry.word}>
      <div className="weather-heading">
        <h2>{entry.word}</h2>
        {pronunciation?.protocol === 'https:' && <>
          <audio key={pronunciation.href} ref={audio} src={pronunciation.href} preload="none" onError={() => setAudioFailed(true)} />
          <button className="icon-button" type="button" aria-label={'Play pronunciation of ' + entry.word}
            onClick={() => {
              setAudioFailed(false)
              const player = audio.current
              if (!player) return
              player.currentTime = 0
              void player.play().catch(() => setAudioFailed(true))
            }}><Volume2 size={18} aria-hidden="true" /></button>
        </>}
        {entry.phonetic && <p>{entry.phonetic}</p>}
      </div>
      {audioFailed && <p role="status">Pronunciation audio is unavailable.</p>}
      {entry.meanings.map(({ partOfSpeech, definitions, synonyms, antonyms }, index) => (
        <section key={partOfSpeech + index} aria-label={partOfSpeech}>
          <h3>{partOfSpeech}</h3>
          <ol>
            {definitions.map(({ definition, example }, index) => <li key={index}>
              {definition}
              {example && <p><q>{example}</q></p>}
            </li>)}
          </ol>
          <WordLinks label="Synonyms" words={[...(synonyms ?? []), ...definitions.flatMap(item => item.synonyms ?? [])]} onQuery={onQuery} />
          <WordLinks label="Antonyms" words={[...(antonyms ?? []), ...definitions.flatMap(item => item.antonyms ?? [])]} onQuery={onQuery} />
        </section>
      ))}
      {origin && <details className="place-hours">
        <summary>Word origin</summary>
        <p>{origin}</p>
      </details>}
      {onWeb && <div className="weather-footer">
        <button type="button" className="text-button weather-web" onClick={onWeb}>Search the web</button>
      </div>}
    </section>
  )
}
