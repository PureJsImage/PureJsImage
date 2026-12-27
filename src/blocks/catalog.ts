import type { BlockDefinition, BlockText } from './block.ts'
import { blur, text as blurText } from './blur/block.ts'
import { calculate, text as calculateText } from './calculate/block.ts'
import { compare, text as compareText } from './compare/block.ts'
import { component, text as componentText } from './component/block.ts'
import { despeckle, text as despeckleText } from './despeckle/block.ts'
import { evenLight, text as evenLightText } from './evenLight/block.ts'
import { expect, text as expectText } from './expect/block.ts'
import { fillHoles, text as fillHolesText } from './fillHoles/block.ts'
import { flip, text as flipText } from './flip/block.ts'
import { gray, text as grayText } from './gray/block.ts'
import { keep, text as keepText } from './keep/block.ts'
import { mask, text as maskText } from './mask/block.ts'
import { match, text as matchText } from './match/block.ts'
import { matchColor, text as matchColorText } from './matchColor/block.ts'
import { median, text as medianText } from './median/block.ts'
import { merge, text as mergeText } from './merge/block.ts'
import { montage, text as montageText } from './montage/block.ts'
import { morphology, text as morphologyText } from './morphology/block.ts'
import { objects, text as objectsText } from './objects/block.ts'
import { outline, text as outlineText } from './outline/block.ts'
import { overlay, text as overlayText } from './overlay/block.ts'
import { pageFacts, text as pageFactsText } from './pageFacts/block.ts'
import { project, text as projectText } from './project/block.ts'
import { rectify, text as rectifyText } from './rectify/block.ts'
import { region, text as regionText } from './region/block.ts'
import { removeBorders, text as removeBordersText } from './removeBorders/block.ts'
import { resize, text as resizeText } from './resize/block.ts'
import { rotate, text as rotateText } from './rotate/block.ts'
import { scaleBar, text as scaleBarText } from './scaleBar/block.ts'
import { sharpen, text as sharpenText } from './sharpen/block.ts'
import { split, text as splitText } from './split/block.ts'
import { statistics, text as statisticsText } from './statistics/block.ts'
import { straighten, text as straightenText } from './straighten/block.ts'
import { subtractBackground, text as subtractBackgroundText } from './subtractBackground/block.ts'
import { text, description as textText } from './text/block.ts'
import { threshold, text as thresholdText } from './threshold/block.ts'

/** The built-in blocks. One folder each. Types, checks, docs and tool definitions come from here. */
export const builtIn = {
  region,
  component,
  resize,
  flip,
  rotate,
  gray,
  blur,
  median,
  sharpen,
  matchColor,
  subtractBackground,
  calculate,
  match,
  project,
  mask,
  threshold,
  morphology,
  fillHoles,
  split,
  objects,
  keep,
  statistics,
  outline,
  merge,
  overlay,
  montage,
  text,
  scaleBar,
  compare,
  despeckle,
  removeBorders,
  evenLight,
  pageFacts,
  straighten,
  rectify,
  expect,
} as const satisfies Record<string, BlockDefinition>
export const blocks: ReadonlyMap<string, BlockDefinition> = new Map(Object.entries(builtIn))

// Keep the help separate so a program that only runs steps can omit it.
export const texts = {
  blur: blurText,
  calculate: calculateText,
  compare: compareText,
  component: componentText,
  despeckle: despeckleText,
  evenLight: evenLightText,
  expect: expectText,
  fillHoles: fillHolesText,
  flip: flipText,
  gray: grayText,
  keep: keepText,
  mask: maskText,
  match: matchText,
  matchColor: matchColorText,
  median: medianText,
  merge: mergeText,
  montage: montageText,
  morphology: morphologyText,
  objects: objectsText,
  outline: outlineText,
  overlay: overlayText,
  pageFacts: pageFactsText,
  project: projectText,
  rectify: rectifyText,
  region: regionText,
  removeBorders: removeBordersText,
  resize: resizeText,
  rotate: rotateText,
  scaleBar: scaleBarText,
  sharpen: sharpenText,
  split: splitText,
  statistics: statisticsText,
  straighten: straightenText,
  subtractBackground: subtractBackgroundText,
  text: textText,
  threshold: thresholdText,
} satisfies { readonly [Name in keyof typeof builtIn]: BlockText<(typeof builtIn)[Name]> }
