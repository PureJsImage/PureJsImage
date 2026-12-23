// Computer Modern without a PDF encoding or a font encoding. These are the
// TeX slots, not ASCII. Leave unrecognized slots unmapped.
const greek = 'ΓΔΘΛΞΠΣΥΦΨΩ'
const letters =
  greek +
  'αβγδϵζηθικλμνξπρστυϕχψωεϑϖϱςφ↼↽⇀⇁↩↪▷◁0123456789.,<╱>⋆∂ABCDEFGHIJKLMNOPQRSTUVWXYZ♭♮♯⌣⌢ℓabcdefghijklmnopqrstuvwxyzıȷ℘⃗'
const signs =
  '−·×∗÷⋄±∓⊕⊖⊗⊘⊙○∘∙≍≡⊆⊇≤≥≼≽∼≈⊂⊃≪≫≺≻←→↑↓↔↗↘≃⇐⇒⇑⇓⇔↖↙∝′∞∈∋△▽̸↦∀∃¬∅ℜℑ⊤⊥ℵABCDEFGHIJKLMNOPQRSTUVWXYZ∪∩⊎∧∨⊢⊣⌊⌋⌈⌉{}⟨⟩|‖↕⇕∖≀√∐∇∫⊔⊓⊑⊒§†‡¶♣♦♥♠'
const delimiters = '()[]⌊⌋⌈⌉{}⟨⟩'
const large =
  delimiters +
  '|‖╱╲()' +
  delimiters +
  '╱╲' +
  delimiters +
  '╱╲╱╲⎛⎞⎝⎠⎡⎤⎣⎦⎧⎫⎩⎭⎨⎬⎪⏐⎜⎟⎢⎥⟨⟩⨆⨆∮∮⊙⊙⊕⊕⊗⊗∑∏∫⋃⋂⨄⋀⋁∑∏∫⋃⋂⨄⋀⋁∐∐'

export function mathEncoding(style: string) {
  if (/^cmmi\d+$/u.test(style)) return letters
  if (/^cmb?sy\d+$/u.test(style)) return signs
  if (/^cmex\d+$/u.test(style)) return large
  return undefined
}

// Additional Type 1 names used by TeX and its symbol fonts.
const names =
  'prime phi1 theta1 omega1 rho1 epsilon1 lessmuch greatermuch angbracketleft angbracketright therefore squiggleright notsubseteql notbar epsiloninv simequal nequivalence intercal bracelefttp braceleftmid braceleftbt bracerighttp bracerightmid bracerightbt braceex summationtext producttext integraltext negationslash circlecopyrt'.split(
    ' ',
  )
const values = '′ϕϑϖϱϵ≪≫⟨⟩∴⇝⊈∤∍≃≢⊺⎧⎨⎩⎫⎬⎭⎪∑∏∫̸©'
export function mathName(name: string) {
  return values[names.indexOf(name.split('.')[0] ?? '')]
}
