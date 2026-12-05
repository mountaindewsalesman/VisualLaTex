import type { FloatSpec } from './figure'

/*
 * LaTeX's float placement (latex.ltx's output routine), on heights alone: where each figure and table
 * goes, page by page. pages.ts feeds it the floats in the order of the source, with how full the current
 * page is at each, and asks it at every page break which floats open the new page.
 *
 * A float can go (\@addtocurcol, when the output routine meets it on the current page):
 *  - here (h), set in the text with \intextsep above and below, when the page has room for it;
 *  - at the top (t) of the current page, or else at its bottom (b), within \topfraction / \bottomfraction
 *    of the page, topnumber / bottomnumber / totalnumber floats, leaving \textfraction for text;
 *  - else it is deferred. At every new page (\@startcolumn) the deferred floats first try to make a page
 *    of floats (\@tryfcolumn: floats allowed on one (p), together more than \floatpagefraction of it),
 *    then each tries the top and the bottom of the new page (\@addtonextcol).
 * No float passes an earlier one of its own type (\@bitor against the lists of floats already placed or
 * deferred). "!" lifts the fractions and the counts. \clearpage (and \end{document}) sets everything
 * still deferred on pages of floats (\@doclearpage, \@makefcolumn).
 */

export interface FloatParams {
  /** \@colht: the text height */
  colht: number
  topfraction: number
  bottomfraction: number
  textfraction: number
  floatpagefraction: number
  topnumber: number
  bottomnumber: number
  totalnumber: number
  floatsep: number
  textfloatsep: number
  intextsep: number
  /** the stretch and shrink of \floatsep, \textfloatsep and \intextsep */
  floatsepGlue: [number, number]
  textfloatsepGlue: [number, number]
  intextsepGlue: [number, number]
  /** \@fptop, \@fpsep, \@fpbot: natural size and fil stretch */
  fptop: [number, number]
  fpsep: [number, number]
  fpbot: [number, number]
}

const PT = 96 / 72.27

/**
 * The parameters of the standard classes (article.cls and size1x.clo) and of amsart, in px.
 * 10pt and 11pt: \floatsep 12pt, \textfloatsep 20pt, \intextsep 12pt, \@fpsep 8pt; 12pt: \intextsep 14pt,
 * \@fpsep 10pt. amsart: fractions .97 (.03 for text, .9 for float pages), 4 floats of each, \floatsep and
 * \intextsep 12pt, \textfloatsep 15pt, no fil above or between floats on a float page.
 */
export function floatParams(cls: 'std' | 'ams', sizePt: number, colht: number): FloatParams {
  if (cls === 'ams')
    return {
      colht,
      topfraction: 0.97,
      bottomfraction: 0.97,
      textfraction: 0.03,
      floatpagefraction: 0.9,
      topnumber: 4,
      bottomnumber: 4,
      totalnumber: 4,
      floatsep: 12 * PT,
      textfloatsep: 15 * PT,
      intextsep: 12 * PT,
      floatsepGlue: [6 * PT, 4 * PT],
      textfloatsepGlue: [8 * PT, 5 * PT],
      intextsepGlue: [6 * PT, 4 * PT],
      fptop: [0, 0],
      fpsep: [8 * PT, 0],
      fpbot: [0, 1],
    }
  const twelve = sizePt >= 11.5
  return {
    colht,
    topfraction: 0.7,
    bottomfraction: 0.3,
    textfraction: 0.2,
    floatpagefraction: 0.5,
    topnumber: 2,
    bottomnumber: 1,
    totalnumber: 3,
    floatsep: 12 * PT,
    textfloatsep: 20 * PT,
    intextsep: (twelve ? 14 : 12) * PT,
    floatsepGlue: [2 * PT, (twelve ? 4 : 2) * PT],
    textfloatsepGlue: [2 * PT, 4 * PT],
    intextsepGlue: [(twelve ? 4 : 2) * PT, (twelve ? 4 : 2) * PT],
    fptop: [0, 1],
    fpsep: [(twelve ? 10 : 8) * PT, 2],
    fpbot: [0, 1],
  }
}

export interface Flt {
  /** index in the document */
  id: number
  /** figure or table: floats of one type keep their order */
  type: string
  spec: FloatSpec
  /** the float box's height (\ht\@currbox, never more than \textheight: \@largefloatcheck) */
  h: number
}

export interface PageFloats {
  top: Flt[]
  bot: Flt[]
  here: Flt[]
  /** a page of floats (no text) */
  fpage: Flt[] | null
  /** \@colroom: the text's room, \@toproom, \@botroom, \@topnum, \@botnum, \@colnum, \@textfloatsheight */
  colroom: number
  toproom: number
  botroom: number
  topnum: number
  botnum: number
  colnum: number
  tfh: number
}

export type Placement = 'here' | 'top' | 'bot' | 'defer'

export class FloatPlacer {
  pages: PageFloats[] = []
  /** \@deferlist */
  defer: Flt[] = []
  constructor(public P: FloatParams) {}

  /** \@floatplacement: a fresh page's counts and rooms */
  private fresh(): PageFloats {
    const P = this.P
    return {
      top: [],
      bot: [],
      here: [],
      fpage: null,
      colroom: P.colht,
      toproom: P.topfraction * P.colht,
      botroom: P.bottomfraction * P.colht,
      topnum: P.topnumber,
      botnum: P.bottomnumber,
      colnum: P.totalnumber,
      tfh: 0,
    }
  }

  page(k: number): PageFloats {
    return (this.pages[k] ??= this.fresh())
  }

  /** the space top floats take from page k's text: the floats, \floatsep between them, \textfloatsep below */
  topArea(k: number): number {
    const t = this.pages[k]?.top ?? []
    return t.length ? t.reduce((a, f) => a + f.h, 0) + (t.length - 1) * this.P.floatsep + this.P.textfloatsep : 0
  }

  botArea(k: number): number {
    const b = this.pages[k]?.bot ?? []
    return b.length ? b.reduce((a, f) => a + f.h, 0) + (b.length - 1) * this.P.floatsep + this.P.textfloatsep : 0
  }

  /**
   * The stretch and shrink the floats of page k add to it: \@makecol sets the text and its top and bottom
   * floats in a box \@colht high, so their \floatsep and \textfloatsep give and take with the text's glue;
   * a float set here brings \intextsep twice.
   */
  glue(k: number): { s: number; t: number } {
    const pg = this.pages[k]
    if (!pg) return { s: 0, t: 0 }
    const P = this.P
    let s = 0
    let t = 0
    for (const l of [pg.top, pg.bot]) {
      if (!l.length) continue
      t += P.textfloatsepGlue[0] + (l.length - 1) * P.floatsepGlue[0]
      s += P.textfloatsepGlue[1] + (l.length - 1) * P.floatsepGlue[1]
    }
    t += 2 * pg.here.length * P.intextsepGlue[0]
    s += 2 * pg.here.length * P.intextsepGlue[1]
    return { s, t }
  }

  /** \@bitor: whether a float of f's type is in one of the lists */
  private blocked(f: Flt, ...lists: Flt[][]): boolean {
    return lists.some((l) => l.some((g) => g.type === f.type))
  }

  /** only p (\@fpstype 8 or 24): never on a text page */
  private onlyP(f: Flt) {
    return !f.spec.h && !f.spec.t && !f.spec.b
  }

  /** \@flsetnum: with "!" a count of 0 still allows one float */
  private num(n: number, f: Flt) {
    return f.spec.bang && n === 0 ? 1 : n
  }

  /** \@flsettextmin */
  private textmin(f: Flt) {
    return f.spec.bang ? 0 : this.P.textfraction * this.P.colht
  }

  /** \@flcheckspace: req grows by the separation (the caller's \@reqcolroom, which keeps growing) */
  private checkSpace(pg: PageFloats, room: number, list: Flt[], f: Flt, req: { v: number }): boolean {
    req.v += list.length ? this.P.floatsep : this.P.textfloatsep
    return pg.colroom > req.v && (room > f.h || f.spec.bang)
  }

  /** \@flupdates */
  private update(pg: PageFloats, where: 'top' | 'bot', f: Flt) {
    const list = where === 'top' ? pg.top : pg.bot
    const d = f.h + (list.length ? this.P.floatsep : this.P.textfloatsep)
    if (where === 'top') {
      pg.topnum--
      pg.toproom -= d
    } else {
      pg.botnum--
      pg.botroom -= d
    }
    pg.colnum--
    pg.colroom -= d
    list.push(f)
  }

  /** \@addtobot */
  private addToBot(pg: PageFloats, f: Flt, req: { v: number }): boolean {
    if (!f.spec.b) return false
    pg.botnum = this.num(pg.botnum, f)
    if (pg.botnum <= 0) return false
    if (!this.checkSpace(pg, pg.botroom, pg.bot, f, req)) return false
    this.update(pg, 'bot', f)
    return true
  }

  /** \@addtotoporbot */
  private addToTopOrBot(pg: PageFloats, f: Flt, req: { v: number }): Placement | null {
    if (f.spec.t) {
      pg.topnum = this.num(pg.topnum, f)
      if (pg.topnum > 0 && this.checkSpace(pg, pg.toproom, pg.top, f, req) && !this.blocked(f, pg.here, pg.bot)) {
        this.update(pg, 'top', f)
        return 'top'
      }
    }
    return this.addToBot(pg, f, req) ? 'bot' : null
  }

  /** \@resethfps: a float that was only allowed here (h, !h) may go to the top of a later page */
  private deferFloat(f: Flt) {
    if (f.spec.h && !f.spec.t && !f.spec.b && !f.spec.p) f.spec = { ...f.spec, t: true }
    this.defer.push(f)
  }

  /**
   * \@addtocurcol: the output routine meets float f on page k, whose text (with its footnotes) is
   * pageht high so far.
   */
  addToCurCol(f: Flt, k: number, pageht: number): Placement {
    const pg = this.page(k)
    let placed: Placement | null = null
    if (!this.onlyP(f)) {
      const req = { v: Math.max(pageht, this.textmin(f) + pg.tfh) + f.h }
      if (pg.colroom > req.v) {
        pg.colnum = this.num(pg.colnum, f)
        if (pg.colnum > 0 && !this.blocked(f, this.defer)) {
          if (this.blocked(f, pg.bot)) placed = this.addToBot(pg, f, req) ? 'bot' : null
          else {
            if (f.spec.h && pg.colroom > req.v + this.P.intextsep) {
              pg.colnum--
              pg.tfh += f.h + 2 * this.P.intextsep
              pg.here.push(f)
              placed = 'here'
            }
            if (!placed) placed = this.addToTopOrBot(pg, f, req)
          }
        }
      }
    }
    if (placed) return placed
    this.deferFloat(f)
    return 'defer'
  }

  /** \@addtonextcol: a deferred float tries the top or the bottom of a new page */
  private addToNextCol(pg: PageFloats, f: Flt) {
    let placed: Placement | null = null
    if (!this.onlyP(f)) {
      const req = { v: f.h + this.textmin(f) }
      if (pg.colroom > req.v) {
        pg.colnum = this.num(pg.colnum, f)
        if (pg.colnum > 0 && !this.blocked(f, this.defer)) placed = this.addToTopOrBot(pg, f, req)
      }
    }
    if (!placed) this.defer.push(f)
  }

  /**
   * \@tryfcolumn: a page of floats from the deferred list, starting with the first float that may go on
   * one and taking every later one that fits, if together they fill more than fpmin. With p false
   * (\@makefcolumn at \clearpage) any float goes and any amount makes a page.
   */
  private tryFColumn(fpmin: number, p = true): Flt[] | null {
    const list = this.defer
    const colht = this.P.colht
    const sep = this.P.fpsep[0]
    const failed: Flt[] = []
    for (let i = 0; i < list.length; i++) {
      const f = list[i]
      if (this.blocked(f, failed) || (p && !f.spec.p) || f.h > colht) {
        failed.push(f)
        continue
      }
      const succeed = [f]
      const fail: Flt[] = []
      let acc = f.h
      for (let j = i + 1; j < list.length; j++) {
        const g = list[j]
        const next = acc + g.h + sep
        if (this.blocked(g, failed, fail) || (p && !g.spec.p) || next > colht) fail.push(g)
        else {
          succeed.push(g)
          acc = next
        }
      }
      if (acc > fpmin) {
        this.defer = [...failed, ...fail]
        return succeed
      }
      failed.push(f)
    }
    return null
  }

  /** \@startcolumn for page k: true when it became a page of floats */
  startColumn(k: number): boolean {
    const pg = (this.pages[k] = this.fresh())
    const fp = this.tryFColumn(this.P.floatpagefraction * this.P.colht)
    if (fp) {
      pg.fpage = fp
      return true
    }
    const old = this.defer
    this.defer = []
    for (const f of old) this.addToNextCol(pg, f)
    return false
  }

  /** the page the text goes on after page k: pages of floats may come first */
  nextTextPage(k: number): number {
    let n = k + 1
    while (this.startColumn(n)) n++
    return n
  }

  /**
   * \clearpage after the text page k (\end{document}): the next page starts as any other, then whatever
   * would go on it and is still deferred is set on pages of floats. Returns the number of pages.
   */
  clearPage(k: number): number {
    let n = this.nextTextPage(k)
    const pg = this.page(n)
    this.defer = [...pg.top, ...pg.bot, ...this.defer]
    this.pages[n] = this.fresh()
    while (this.defer.length) {
      const fp = this.tryFColumn(-Infinity, false)
      if (!fp) break
      this.page(n).fpage = fp
      n++
    }
    return n
  }

  /**
   * Where the floats of a page of floats go, from the top of its text area: \@fptop above the first,
   * \@fpsep between them, \@fpbot below, their fil stretch sharing what the floats leave free.
   */
  floatPageTops(fp: Flt[]): number[] {
    const P = this.P
    const nat = fp.reduce((a, f) => a + f.h, 0) + P.fptop[0] + P.fpbot[0] + (fp.length - 1) * P.fpsep[0]
    const fil = P.fptop[1] + P.fpbot[1] + (fp.length - 1) * P.fpsep[1]
    const per = fil > 0 ? Math.max(0, P.colht - nat) / fil : 0
    const out: number[] = []
    let y = P.fptop[0] + per * P.fptop[1]
    for (const f of fp) {
      out.push(y)
      y += f.h + P.fpsep[0] + per * P.fpsep[1]
    }
    return out
  }
}
