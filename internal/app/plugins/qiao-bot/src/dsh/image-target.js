// The byte budget of an image request target (attachments.readImageRequest, an adapter's
// imageRequestTarget). dsh 0.3.0 reads maxImageBytes (the hard cap) and imageTargetBytes
// (what encoding aims for; llm-pi-ai gives the cap itself); before 0.3.0 it was maxBytes.
// Without the new names a turn with an image fails. All three are given.
//
// Used by dsh-qiao-gateway (lib/request.js).

/** @param {number} maxBytes */
export function imageBytes(maxBytes) {
  return { maxBytes, maxImageBytes: maxBytes, imageTargetBytes: maxBytes }
}
