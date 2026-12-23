type Part = { text: string; image?: string; link?: string; time?: number };

function commentParts(message: string, emotes: Readonly<Record<string, string>>, duration: number, page: number): Part[] {
  const parts: Part[] = [];
  const pattern = /https?:\/\/[^\s<>"'，。！？、（）]+|\[[^\]\r\n]{1,50}\]|(?<![\d:])(?:P(\d+)\s*)?(?:(\d{1,3}):)?(\d{1,2}):([0-5]\d)(?![\d:])/gi;
  let offset = 0;
  for (const match of message.matchAll(pattern)) {
    const [text, part, hours, minutes, seconds] = match;
    if (offset < match.index) parts.push({ text: message.slice(offset, match.index) });
    const token: Part = { text };
    if (minutes) {
      const time = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds);
      if ((!hours || Number(minutes) < 60) && (!part || Number(part) === page) && time < duration) token.time = time;
    } else if (text.startsWith("[")) token.image = emotes[text];
    else if (URL.canParse(text)) {
      const url = new URL(text);
      if (!url.username && !url.password) token.link = url.href;
    }
    parts.push(token);
    offset = match.index + text.length;
  }
  if (offset < message.length) parts.push({ text: message.slice(offset) });
  return parts;
}

export { commentParts };
