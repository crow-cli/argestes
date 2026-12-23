#import "../shared.typ": *

#set document(title: "Building Agentic Systems — Introduction")

#html.elem("style")[#google-fonts #book-css]

#html.elem("div", attrs: (class: "container"))[
  #html.elem("nav", attrs: (class: "toc"))[
    #html.elem("h2")[Contents]
    #html.elem("ul")[
      #toc-item([Introduction], "./01_intro.html", active: true)
      #toc-item([The Anatomy of an Agent], "./02_anatomy.html")
      #toc-item([Protocols], "./03_protocols.html")
    ]
  ]

  #html.elem("main", attrs: (class: "content"))[
    #chapter-nav(
      next: (url: "./02_anatomy.html", title: [The Anatomy of an Agent])
    )
    #include "../content/01_intro.typ"
    #chapter-nav(
      next: (url: "./02_anatomy.html", title: [The Anatomy of an Agent])
    )
  ]
]
