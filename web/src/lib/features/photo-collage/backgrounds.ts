/** Shared artwork only. User-selected copies are stored by the authenticated resource API. */
export const collageBackgrounds = [
  { id: '01-papier-ivoire', category: 'neutral', name: 'ivory_paper' },
  { id: '02-lin-vegetal', category: 'love', name: 'botanical_linen' },
  { id: '03-bleu-mineral', category: 'travel', name: 'mineral_blue' },
  { id: '04-nuit-cuivree', category: 'autumn', name: 'copper_night' },
  { id: '05-confettis-pastel', category: 'birthday', name: 'pastel_confetti' },
  { id: '06-noir-champagne', category: 'party', name: 'champagne_black' },
  { id: '07-pivoines-aquarelle', category: 'flower', name: 'watercolor_peonies' },
  { id: '08-fleurs-des-champs', category: 'flower', name: 'wildflowers' },
  { id: '09-coeurs-de-soie', category: 'love', name: 'silk_hearts' },
  { id: '10-velours-grenat', category: 'love', name: 'garnet_velvet' },
  { id: '11-nuit-de-fete', category: 'party', name: 'party_night' },
  { id: '12-rubans-festifs', category: 'party', name: 'festive_ribbons' },
  { id: '13-ballons-pastel', category: 'birthday', name: 'pastel_balloons' },
  { id: '14-bougies-et-etoiles', category: 'birthday', name: 'candles_stars' },
  { id: '15-foret-de-fougeres', category: 'nature', name: 'fern_forest' },
  { id: '16-dunes-et-graminees', category: 'nature', name: 'dunes_grasses' },
] as const;

export type CollageBackground = (typeof collageBackgrounds)[number];
export type CollageBackgroundCategory = 'all' | CollageBackground['category'];

export function collageBackgroundUrl(background: CollageBackground, thumbnail = false) {
  return `/collage-backgrounds/${background.id}${thumbnail ? '.webp' : '.png'}`;
}
