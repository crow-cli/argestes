#import "shared.typ": *

#set document(title: "Building Agentic Systems")

#let index-css = book-css + ".hero {
  text-align: center;
  padding: 4rem 0 3rem;
}
.hero h1 {
  font-size: 2.8rem;
  margin-bottom: 0.5rem;
}
.hero .subtitle {
  font-size: 1.25rem;
  color: var(--muted);
  font-style: italic;
  margin-bottom: 2rem;
}
.chapter-list {
  list-style: none;
  padding: 0;
  max-width: 600px;
  margin: 0 auto;
}
.chapter-list li {
  margin-bottom: 1.5rem;
  padding: 1.5rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: white;
}
.chapter-list a {
  font-size: 1.2rem;
  font-weight: 600;
  text-decoration: none;
  color: var(--fg);
}
.chapter-list a:hover { color: var(--accent); }
.chapter-list .desc {
  color: var(--muted);
  font-size: 0.95rem;
  margin-top: 0.3rem;
}
"

#html.elem("style")[#google-fonts #index-css]

#html.elem("div", attrs: (class: "container"))[
  #html.elem("nav", attrs: (class: "toc"))[
    #html.elem("h2")[Contents]
    #html.elem("ul")[
      #toc-item([Introduction], "./chapters/01_intro.html")
      #toc-item([The Anatomy of an Agent], "./chapters/02_anatomy.html")
      #toc-item([Protocols], "./chapters/03_protocols.html")
    ]
  ]

  #html.elem("main", attrs: (class: "content"))[
    #html.elem("div", attrs: (class: "hero"))[
      #html.elem("h1")[Building Agentic Systems]
      #html.elem("p", attrs: (class: "subtitle"))[A field guide to designing LLM agents that actually work in production]
    ]

    #html.elem("h2")[Chapters]
    #html.elem("ul", attrs: (class: "chapter-list"))[
      #html.elem("li")[
        #html.elem("a", attrs: (href: "./chapters/01_intro.html"))[1. Introduction]
        #html.elem("p", attrs: (class: "desc"))[Who this book is for, what production agents look like, and why most demos never ship.]
      ]
      #html.elem("li")[
        #html.elem("a", attrs: (href: "./chapters/02_anatomy.html"))[2. The Anatomy of an Agent]
        #html.elem("p", attrs: (class: "desc"))[Perception, reasoning, and action — the three subsystems every production agent needs.]
      ]
      #html.elem("li")[
        #html.elem("a", attrs: (href: "./chapters/03_protocols.html"))[3. Protocols]
        #html.elem("p", attrs: (class: "desc"))[MCP for tools, ACP for agents — how standardized protocols connect the ecosystem.]
      ]
    ]
  ]
]
