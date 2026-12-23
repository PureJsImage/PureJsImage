// The worker sends the reader's full message. Keep it under Error details.
export function explainError(text: string, reading: string | undefined) {
  if (/same name|names overlap/u.test(text))
    return { message: 'Two names overlap. Choose their folder or rename one file and try again.' }
  if (/index.*(?:limit|too large)|smaller collection/iu.test(text))
    return { message: 'There are too many pictures for this index. Choose a smaller folder.' }
  if (text.includes('Cannot align these images')) {
    const reason = text.includes('images (no)')
      ? 'These pictures do not seem to show the same thing, so they cannot be lined up.'
      : text.includes('Several places fit')
        ? 'These pictures line up in several places. Try a wider view with more detail.'
        : 'There are too few clear matches to line up these pictures reliably.'
    return {
      message: `${reason} Choose another pair. If the pictures already match in size and position, compare without alignment.`,
      retry: true,
    }
  }
  if (/pixels of the two images (have different sizes|are shifted)/u.test(text))
    return {
      message:
        'The pixels do not line up. Turn on automatic alignment or choose pictures with the same pixel spacing and position.',
    }
  if (/different sizes|sizes differ/u.test(text))
    return {
      message:
        'The pictures have different sizes. Turn on automatic alignment or choose pictures of the same size.',
    }
  if (
    /different coordinate systems|do not overlap|different places|cannot be laid over/u.test(text)
  )
    return {
      message:
        'These pictures do not cover the same area in the same coordinates. Choose two views of the same place.',
    }
  if (/password|encrypted/iu.test(text))
    return {
      message: 'This file is locked. Open it in its original app and save an unlocked copy.',
    }
  if (/JSON text|HTML page/u.test(text))
    return {
      message: `${reading ?? 'The file'} contains ${text.includes('JSON') ? 'JSON text' : 'a web page'}. Check the download and choose the picture itself.`,
    }
  if (
    /PDF program|not a supported scan|no figures|0 figures/u.test(text) &&
    !/incomplete/u.test(text)
  )
    return {
      message:
        'This tool can only show PDF scans and figures. To see text or drawings, save the page as a picture in a PDF app and open it here.',
    }
  if (/working memory|too large|exceeds .*limit|too many pixels/iu.test(text))
    return {
      message:
        'This picture is too large to process here. Try a smaller copy or crop the part you need first.',
    }
  if (text.includes('The file is empty'))
    return { message: `${reading ?? 'The file'} is empty. Choose a copy that contains a picture.` }
  if (/cut off|incomplete|damaged|truncated/iu.test(text))
    return {
      message: `${reading ?? 'The file'} seems incomplete or damaged. Save a fresh copy and try again.`,
    }
  if (reading)
    return {
      message: `Could not read a picture from ${reading}. Check the file or choose another file, such as a PNG or JPEG.`,
    }
  if (
    /^(Choose |Enter |Select |Use distinct names|The sample |The image worker |No file |The pictures have no pixels)/u.test(
      text,
    )
  )
    return { message: text }
  return {
    message:
      'Could not show this selection. Try a different picture or save a copy as PNG or JPEG.',
  }
}
