/** Hands a decrypted Blob to the browser as a download. The type is forced to octet-stream: a hostile `text/html` blob must never be navigable. */
export function saveBlob(blob: Blob, name: string): void {
  const safe = new Blob([blob], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(safe);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
