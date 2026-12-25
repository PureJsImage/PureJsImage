const unsafe = /[\u007f-\u009f\u2028\u2029\p{Bidi_Control}]/gu

/**
 * JSON keeps some letters that can change a terminal or the order of the text around them. As codes
 * they stay the same JSON.
 */
export const escaped = (json: string) =>
  json.replace(unsafe, (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`)
