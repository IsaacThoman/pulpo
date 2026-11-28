/** Bump the version when curated factors change so ranking experiments can identify the table. */
export const DOMAIN_SIGNALS_VERSION = 1

export const domainSignals = {
  officialDocs: [
    'developer.mozilla.org', 'docs.python.org', 'docs.rs', 'react.dev', 'go.dev', 'learn.microsoft.com',
    'rfc-editor.org', 'w3.org', 'kernel.org', 'man7.org', 'postgresql.org', 'developer.apple.com',
    'nodejs.org', 'typescriptlang.org', 'docs.oracle.com', 'docs.github.com', 'rust-lang.org', 'kubernetes.io',
  ],
  primary: ['ietf.org', 'nasa.gov', 'who.int', 'worldbank.org', 'arxiv.org', 'pubmed.ncbi.nlm.nih.gov'],
  scraper: ['codegrepper.com', 'copyprogramming.com', 'bobbyhadz.com', 'gpttutorpro.com', 'stackprinter.appspot.com', 'exchangetuts.com', '9to5answer.com'],
  contentMill: ['contentfarm.com', 'ehow.com', 'answers.com', 'thecoldwire.com', 'bestreviews.com', 'bestproducts.com', '10best.com'],
  clutter: ['pinterest.com', 'quora.com'],
  secondaryDocs: ['w3schools.com', 'geeksforgeeks.org'],
  smallWeb: ['bearblog.dev', 'substack.com', 'marginalia-search.com', 'wiby.me', 'simonwillison.net', 'danluu.com', 'jvns.ca', 'matklad.github.io'],
  largePlatforms: ['google.com', 'amazon.com', 'facebook.com', 'instagram.com', 'youtube.com', 'tiktok.com', 'pinterest.com', 'linkedin.com'],
} as const
