#import "../shared.typ": *

#set document(title: "Building Agentic Systems — Protocols")

#html.elem("style")[#google-fonts #book-css]

#html.elem("div", attrs: (class: "container"))[
  #html.elem("nav", attrs: (class: "toc"))[
    #html.elem("h2")[Contents]
    #html.elem("ul")[
      #toc-item([Introduction], "./01_intro.html")
      #toc-item([The Anatomy of an Agent], "./02_anatomy.html")
      #toc-item([Protocols], "./03_protocols.html", active: true)
    ]
  ]

  #html.elem("main", attrs: (class: "content"))[
    #chapter-nav(
      prev: (url: "./02_anatomy.html", title: [The Anatomy of an Agent])
    )
    #include "../content/03_protocols.typ"
    #chapter-nav(
      prev: (url: "./02_anatomy.html", title: [The Anatomy of an Agent])
    )
  ]
]
