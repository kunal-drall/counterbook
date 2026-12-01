/**
 * Inline script for the pitch page. It runs before first paint and copies the slide number
 * from the URL hash onto <html data-pk-slide>, so a deep link such as /pitch#4 never flashes slide 1.
 * Kept out of Deck.tsx because that module is a client module and this runs on the server.
 */
export function deckBoot(total: number): string {
  return `try{var n=parseInt(location.hash.slice(1),10);document.documentElement.setAttribute('data-pk-slide',n>=1&&n<=${total}?String(n):'1')}catch(e){}`;
}
