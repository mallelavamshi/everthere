/** The words on the "About {child}" screen. Plain and warm; one hint and one example under every field. */
export interface AboutFieldCopy {
  label: string;
  hint: string;
  example: string;
  placeholder: string;
}

export const aboutCopy = (child: string) => ({
  loves: { label: `What ${child} loves`, hint: 'Toys, shows, foods, games.', example: 'e.g. Bluey, dinosaurs, mango', placeholder: 'Bluey, dinosaurs…' },
  people: { label: `People and pets in ${child}'s world`, hint: `So the avatar knows who ${child} means.`, example: 'e.g. Grandma Lucy, Biscuit the dog', placeholder: 'Grandma Lucy…' },
  comfortThings: { label: `What comforts ${child}`, hint: `The things that help when ${child} is upset.`, example: 'e.g. a blanket called Bun-bun, back rubs', placeholder: 'A blanket, a song…' },
  words: { label: 'Family words', hint: 'Words only your family uses.', example: 'e.g. baba = bottle', placeholder: 'baba = bottle' },
  hardThings: { label: 'Hard things right now', hint: `What's going on, so the avatar is gentle if ${child} brings it up.`, example: 'e.g. new baby brother', placeholder: "What's going on" },
  neverTopics: { label: 'Never talk about', hint: 'The avatar will never bring these up.', example: 'e.g. the hospital stay', placeholder: 'Something tender or scary' },
  memories: { label: 'Happy memories', hint: 'Happy moments the avatar can bring up.', example: 'e.g. the beach day we found a crab and named it Kevin', placeholder: 'A happy moment' },
  stories: { label: 'Our stories', hint: `Stories you tell ${child}, so the avatar tells them your way.`, example: 'e.g. The Sleepy Little Bear', placeholder: '' },
});

export const READINESS_LABELS = {
  loves: 'what they love',
  people: 'people and pets',
  comfortThings: 'what comforts them',
  words: 'family words',
  hardThings: 'hard things',
  memories: 'happy memories',
  stories: 'stories',
  nicknames: 'nicknames',
  phrases: 'comfort phrases',
} as const;
