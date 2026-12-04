/// <reference lib="webworker" />
import nspell from 'nspell'

type Msg =
  | { type: 'init'; aff: string; dic: string; personal: string[] }
  | { type: 'check'; id: number; words: string[] }
  | { type: 'suggest'; id: number; word: string }
  | { type: 'add'; word: string }

let spell: ReturnType<typeof nspell> | null = null
const queue: Msg[] = []

function handle(m: Msg) {
  if (!spell) return
  if (m.type === 'check') postMessage({ id: m.id, bad: m.words.filter((w) => !spell!.correct(w)) })
  else if (m.type === 'suggest') postMessage({ id: m.id, suggestions: spell.suggest(m.word).slice(0, 6) })
  else if (m.type === 'add') spell.add(m.word)
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data
  if (m.type === 'init') {
    const [aff, dic] = await Promise.all([fetch(m.aff).then((r) => r.text()), fetch(m.dic).then((r) => r.text())])
    spell = nspell(aff, dic)
    for (const w of m.personal) spell.add(w)
    while (queue.length) handle(queue.shift()!)
    postMessage({ ready: true })
  } else if (!spell) queue.push(m)
  else handle(m)
}
