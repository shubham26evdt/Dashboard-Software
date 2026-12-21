// Helpers for handing a password to somebody.

/** Easy to read out and type: no 0/o or 1/i/l. */
export function newPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const text = Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => alphabet[n % alphabet.length]).join('');
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard is only offered on https and localhost.
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    (document.querySelector('.modal') ?? document.body).appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}
