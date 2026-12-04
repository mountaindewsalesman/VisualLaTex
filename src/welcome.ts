export const WELCOME_TEX = String.raw`\documentclass[11pt,letterpaper]{article}
\begin{document}

\begin{center}
  {\LARGE\bfseries Welcome to Visual LaTeX\par}

  Write like in a word processor. Get real \LaTeX{} out.
\end{center}

\section{Math, as fast as you can think it}

Press \$ anywhere to start an equation, type, then press \$ again to keep writing. For example Euler's identity $e^{i\pi}+1=0$, or the Gaussian integral $\int_{-\infty}^{\infty}e^{-x^2}\,dx=\sqrt{\pi}$. Inside an equation, / builds a fraction, ^ a superscript, _ a subscript, and typing commands such as \textbackslash{}log, \textbackslash{}alpha or \textbackslash{}infinity turns them into symbols. Use the arrow keys to move between the slots, just like a graphing calculator.

Press \$\$ on an empty line for a display equation:
\begin{equation}
  \sum_{n=1}^{\infty}\frac{1}{n^2}=\frac{\pi^2}{6}
\end{equation}

\section{Formatting}

\textbf{Bold}, \textit{italic}, \uline{underlined}, {\large bigger}, {\small smaller} and \textcolor[HTML]{C0392B}{colored} text work from the toolbar or the usual shortcuts. Type / at the start of a line for the block menu, or use Markdown shortcuts:
\begin{itemize}
  \item \texttt{\# } for a section, \texttt{\#\# } for a subsection
  \item \texttt{- } for a bullet list and \texttt{1. } for a numbered list
  \item Ctrl+Enter starts a new page
\end{itemize}

\subsection{Images and tables}

Drag and drop (or paste) an image anywhere. Drag it to move it, drag a corner to scale it, and give it a caption to turn it into a numbered figure.

\begin{center}
\begin{tabular}{|l|l|}
\hline
\textbf{You do} & \textbf{LaTeX gets} \\ \hline
Section & \texttt{\textbackslash section} \\ \hline
$ x^2 $ & \texttt{\$x\textasciicircum 2\$} \\ \hline
\end{tabular}
\end{center}

\section{Your documents}

Everything is saved automatically in this browser (menu at the top left). Use \textbf{Download} to get a .tex file, a .zip with images, or a PDF, or open the document directly in Overleaf. Click \textbf{LaTeX source} to see, or edit, the code behind this page.

\end{document}
`
