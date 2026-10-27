import ALBUM_FILE_NAMES from "./albumFiles.generated.js";

export const ALBUM_PHOTOS = Object.freeze(ALBUM_FILE_NAMES.map((fileName, index) => Object.freeze({
  id: `album-${index + 1}`,
  title: `Club Milestone ${index + 1}`,
  src: `/album/${encodeURIComponent(fileName)}`,
  alt: `Robotics & AI Club Photo ${index + 1}`,
  link: "https://www.instagram.com/robotics_aiclub.ests/",
})));

export function shufflePhotos(photos) {
  const shuffled = [...photos];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
  }
  return shuffled;
}

export function pickRandomAlbumPhotos(count = 7) {
  return shufflePhotos(ALBUM_PHOTOS).slice(0, Math.max(0, Math.min(count, ALBUM_PHOTOS.length)));
}
