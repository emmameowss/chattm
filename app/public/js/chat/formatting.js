const TOKEN = new RegExp([
  "(?<fence>```(?:[a-z0-9+#-]*\\n)?(?<block>\\s*[^\\s`][\\s\\S]*?)```\\n?)",
  "(?<tick>`(?<code>[^`\\n]+)`)",
  "(?<shrug>¯\\\\_\\(ツ\\)_\\/¯)",
  "\\\\(?<escaped>[\\\\*_~|`])",
  "(?<link>https?:\\/\\/(?:(?!\\|\\||\\*\\*|~~|`)\\S)+)",
  "(?<atom>\\/dm\\/files\\/[a-f0-9-]{36}(?:\\.[a-z0-9]+)?|@[a-zA-Z0-9_-]+|:[a-z0-9_-]+:)",
  "(?<marker>\\|\\||\\*+|_+|~+)",
].join("|"), "g");

const STYLES = { "**": "bold", "*": "italic", "_": "italic", "~~": "strike", "||": "spoiler" };
const BEFORE_OPEN = /^$|[\s([{"'*_~|]/;
const AFTER_CLOSE = /^$|[\s.,!?;:)\]}"'*_~|]/;

function tokenize(text) {
  const tokens = [];
  let index = 0;
  for (const match of text.matchAll(TOKEN)) {
    const { block, code, shrug, escaped, link, atom, marker } = match.groups;
    const end = match.index + match[0].length;
    if (match.index > index) tokens.push({ type: "text", text: text.slice(index, match.index) });
    if (block !== undefined) tokens.push({ type: "block", text: block.replace(/\n$/, "") });
    else if (code !== undefined) tokens.push({ type: "code", text: code });
    else if (link) tokens.push({ type: "link", text: link });
    else if (atom) tokens.push({ type: "atom", text: atom });
    else if (marker) tokens.push({ type: "marker", text: marker, before: text.charAt(match.index - 1), after: text.charAt(end) });
    else tokens.push({ type: "text", text: shrug ?? escaped });
    index = end;
  }
  if (index < text.length) tokens.push({ type: "text", text: text.slice(index) });
  return tokens;
}

export function parseFormatting(text) {
  const tokens = tokenize(text);
  const stack = [{ marker: null, children: [] }];
  let spoilersLeft = tokens.filter((token) => token.text === "||" && token.type === "marker").length;
  const add = (node) => stack.at(-1).children.push(node);
  const open = (marker) => stack.push({ marker, children: [] });
  const flatten = () => {
    const frame = stack.pop();
    stack.at(-1).children.push({ type: "text", text: frame.marker }, ...frame.children);
  };
  const findOpen = (markers) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (markers.includes(stack[i].marker)) return i;
      if (stack[i].marker === "||") return -1;
    }
    return -1;
  };
  const close = (position) => {
    while (stack.length - 1 > position) flatten();
    const frame = stack.pop();
    if (frame.children.length) add({ type: STYLES[frame.marker], children: frame.children });
    else add({ type: "text", text: frame.marker + frame.marker });
  };

  const addMarker = ({ text: run, before, after }) => {
    if (run === "||") {
      const position = findOpen(["||"]);
      if (position > 0) close(position);
      else if (spoilersLeft > 1) open("||");
      else add({ type: "text", text: run });
      spoilersLeft--;
      return;
    }
    const limit = { "*": 3, "_": 1, "~": 2 }[run[0]];
    if (run.length > limit || run === "~") {
      add({ type: "text", text: run });
      return;
    }
    let left = run.length;
    while (left > 0) {
      const single = run[0];
      const closable = [];
      if (/\S/.test(before)) {
        if (left >= 2) closable.push(single + single);
        if (single !== "~" && AFTER_CLOSE.test(after)) closable.push(single);
      }
      const position = findOpen(closable);
      if (position > 0) {
        left -= stack[position].marker.length;
        close(position);
        continue;
      }
      const marker = left >= 2 ? single + single : single;
      if (/\S/.test(after) && (marker.length === 2 || BEFORE_OPEN.test(before))) open(marker);
      else add({ type: "text", text: marker });
      left -= marker.length;
    }
  };

  const addLink = (link) => {
    const tail = link.match(/[*_]*$/)[0];
    for (let size = tail.length; size > 0; size--) {
      const suffix = tail.slice(-size);
      if ([...suffix].every((char, i) => stack.at(-1 - i).marker === char)) {
        add({ type: "link", text: link.slice(0, -size) });
        for (let i = 0; i < size; i++) close(stack.length - 1);
        return;
      }
    }
    add({ type: "link", text: link });
  };

  for (const token of tokens) {
    if (token.type === "marker") addMarker(token);
    else if (token.type === "link") addLink(token.text);
    else add(token);
  }
  while (stack.length > 1) flatten();
  return stack[0].children;
}

export function plainText(text, spoiler = "[spoiler]") {
  const flat = (nodes) => nodes.map((node) =>
    node.type === "spoiler" ? spoiler : node.children ? flat(node.children)
      : node.type === "block" ? `${node.text}\n` : node.text).join("");
  return flat(parseFormatting(text || ""));
}

export function keywordPattern(keywords) {
  if (!keywords.length) return null;
  const words = [...keywords].sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/\s+/g, "\\s+"));
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
}
