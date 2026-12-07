const allowedMediaDomains = [
  'cdn.chattm.app',
  'chattm.app',
  'imgur.com', 'i.imgur.com',
  'youtube.com', 'youtu.be',
  'vimeo.com',
  'giphy.com', 'media.giphy.com',
  'tenor.com', 'media.tenor.com',
  'streamable.com',
  'gfycat.com',
  'twitch.tv',
  'spotify.com'
];

try {
  if (process.env.AWS_S3_PUBLIC_URL) {
    const host = new URL(process.env.AWS_S3_PUBLIC_URL).hostname.toLowerCase();
    if (host && !allowedMediaDomains.includes(host)) allowedMediaDomains.push(host);
  }
} catch (e) {
  console.log("couldn't parse AWS_S3_PUBLIC_URL for the media allowlist");
}

const mediaExtensions = /\.(jpg|jpeg|png|gif|webp|bmp|svg|mp4|mov|avi|webm|mkv|flv|wmv|m4v)(\?.*)?$/i;

function isAllowedMediaHost(hostname) {
  return allowedMediaDomains.some(
    (domain) => hostname === domain || hostname.endsWith('.' + domain),
  );
}

export function containsBlockedLink(text) {
  if (!text) return false
  const urls = [...text.matchAll(/(?=(https?:\/\/(?:(?!\|\||\*\*|~~|`)\S)+))/gi)]
    .flatMap(([, url]) => [url, url.replace(/[*_]+$/, "")])

  for (const url of urls) {
    try {
      const urlObj = new URL(url)
      if (!mediaExtensions.test(url)) continue
      if (!isAllowedMediaHost(urlObj.hostname.toLowerCase())) return true
    } catch (e) {
      continue;
    }
  }
  return false
}

export function isBlockedImageUrl(image) {
  if (image === undefined || image === null || image === "") return false;
  if (typeof image !== "string") return true;
  try {
    const urlObj = new URL(image);
    if (!["http:", "https:"].includes(urlObj.protocol)) return true;
    return !isAllowedMediaHost(urlObj.hostname.toLowerCase());
  } catch (e) {
    return true;
  }
}
