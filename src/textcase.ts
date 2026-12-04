import { Mark, mergeAttributes } from '@tiptap/core'

/** Letter case: \MakeUppercase{…}, \MakeLowercase{…} and \textsc{…} (small caps). */
export type TextCase = 'upper' | 'lower' | 'sc'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textCase: { toggleTextCase: (c: TextCase) => ReturnType }
  }
}

export const TextCaseMark = Mark.create({
  name: 'textCase',
  addAttributes() {
    return { case: { default: 'upper', parseHTML: (el) => el.getAttribute('data-case') } }
  },
  parseHTML() {
    return [{ tag: 'span[data-case]' }, { style: 'font-variant=small-caps', getAttrs: () => ({ case: 'sc' }) }, { style: 'text-transform=uppercase', getAttrs: () => ({ case: 'upper' }) }]
  },
  renderHTML({ HTMLAttributes, mark }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-case': mark.attrs.case, class: `tc-${mark.attrs.case}` }), 0]
  },
  addCommands() {
    return {
      toggleTextCase:
        (c) =>
        ({ editor, commands }) =>
          editor.isActive('textCase', { case: c }) ? commands.unsetMark('textCase') : commands.setMark('textCase', { case: c }),
    }
  },
})

export function textCaseLatex(c: string, inner: string): string {
  if (c === 'sc') return `\\textsc{${inner}}`
  if (c === 'lower') return `\\MakeLowercase{${inner}}`
  return `\\MakeUppercase{${inner}}`
}
