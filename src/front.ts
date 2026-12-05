import { Mark } from '@tiptap/core'

/*
 * \maketitle's author block. article.cls sets \@author in tabular columns, one per \and:
 *
 *   {\large \lineskip .5em \begin{tabular}[t]{c} \@author \end{tabular}\par}
 *   \and = \end{tabular}\hskip 1em \@plus .17fil\begin{tabular}[t]{c}
 *
 * so each author is a column of centred rows (\\ ends a row), the columns top-aligned and set
 * in one centred line (\centering: \leftskip and \rightskip are 0pt plus 1fil). The authorCol
 * mark wraps one column's content; the \and between columns is a raw inline command that
 * the stylesheet turns into a gap of 1em with .17 of the fil stretch (classstyle.ts).
 */
export const AuthorCol = Mark.create({
  name: 'authorCol',
  inclusive: false,
  excludes: '',
  parseHTML() {
    return [{ tag: 'span.au-col' }]
  },
  renderHTML() {
    return ['span', { class: 'au-col' }, 0]
  },
})
