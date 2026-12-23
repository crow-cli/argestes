// PDF Book Master
// Compile: typst compile book_pdf.typ

#set document(title: "Building Agentic Systems")
#set heading(numbering: "1.")

#align(center)[
  #text(2em, weight: "bold")[Building Agentic Systems]
  #v(0.5em)
  #text(1.1em, style: "italic")[A field guide to designing LLM agents that actually work in production]
  #v(2em)
]

#include "content/01_intro.typ"
#pagebreak()

#include "content/02_anatomy.typ"
#pagebreak()

#include "content/03_protocols.typ"
