// ---------------------------------------------------------------------------
// Who can play an actor. PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
//
// Each person is a file in public/people (built by scripts/people from the
// Microsoft Rocketbox library, MIT; see public/people/LICENSE.txt): <id>.glb,
// the body, and <id>.webp, a portrait. Only names live here, because the
// scene model needs them at boot; personRenderer.ts loads the rest when an
// actor is drawn.
//
// The first letter of an id is the body: 'm' or 'w'. Everyone with the same
// body has the same skeleton and performs the same movements (movement.ts).
// ---------------------------------------------------------------------------

export interface PersonInfo {
  id: string;
  label: string;
}

/**
 * In casting order: a new actor gets the first person nobody else in the set
 * is, so men and women alternate and the uniforms come last.
 */
export const PEOPLE: readonly PersonInfo[] = [
  { id: 'm-jacket', label: 'Grey jacket' },
  { id: 'w-suit', label: 'Dark suit' },
  { id: 'm-denim', label: 'Denim jacket' },
  { id: 'w-cardigan', label: 'Cardigan' },
  { id: 'm-tweed', label: 'Tweed jacket' },
  { id: 'w-knit', label: 'Knit dress' },
  { id: 'm-hood', label: 'Hooded jacket' },
  { id: 'w-green', label: 'Green top' },
  { id: 'm-tee', label: 'Dark T-shirt' },
  { id: 'w-blazer', label: 'Red blazer' },
  { id: 'm-plaid', label: 'Plaid shirt' },
  { id: 'w-leather', label: 'Leather jacket' },
  { id: 'm-suit', label: 'Suit and tie' },
  { id: 'w-party', label: 'Patterned top' },
  { id: 'w-scarf', label: 'Headscarf' },
  { id: 'm-police', label: 'Police officer' },
  { id: 'w-doctor', label: 'Doctor' },
  { id: 'm-fire', label: 'Firefighter' },
  { id: 'w-chef', label: 'Chef' },
  { id: 'm-army', label: 'Soldier' },
];

/** The plain figure: a choice, and what stands in when a person cannot be loaded. */
export const PLAIN_FIGURE: PersonInfo = { id: 'plain', label: 'Plain figure' };

/** How tall each body stands without hair or a hat, meters. */
export const BODY_HEIGHT_M = { m: 1.8, w: 1.72 } as const;
/** The plain figure's height as built, meters. */
export const PLAIN_HEIGHT_M = 1.675;

export type Body = keyof typeof BODY_HEIGHT_M;

/** Where a person's portrait is, under the site's root. */
export function portraitPath(id: string): string {
  return `people/${id}.webp`;
}

export function isPersonId(id: unknown): id is string {
  return id === PLAIN_FIGURE.id || PEOPLE.some((p) => p.id === id);
}

export function personInfo(id: string | undefined): PersonInfo {
  return PEOPLE.find((p) => p.id === id) ?? PLAIN_FIGURE;
}

export function bodyOf(id: string): Body {
  return id[0] === 'm' ? 'm' : 'w';
}

/** The height a person has unless someone sets another, meters. */
export function naturalHeightM(id: string | undefined): number {
  return id === undefined || id === PLAIN_FIGURE.id ? 1.75 : BODY_HEIGHT_M[bodyOf(id)];
}

/** How tall an actor stands, meters: the height set for it times its scale. */
export function actorHeightM(a: { person?: string; heightM?: number; scale?: number }): number {
  return (a.heightM ?? naturalHeightM(a.person)) * (a.scale ?? 1);
}

/** Gives an actor to somebody else. A height nobody chose goes with the person. */
export function recast(a: { person?: string; heightM?: number }, person: string): void {
  if (a.heightM === undefined || Math.abs(a.heightM - naturalHeightM(a.person)) < 0.005) a.heightM = naturalHeightM(person);
  a.person = person;
}

/** Who a new actor is: the first person not in the set yet, else the one seen least. */
export function nextPerson(actors: readonly { person?: string }[]): string {
  let best = PEOPLE[0].id;
  let fewest = Infinity;
  for (const p of PEOPLE) {
    const n = actors.filter((a) => a.person === p.id).length;
    if (n < fewest) {
      best = p.id;
      fewest = n;
    }
  }
  return best;
}

/** The person after (dir 1) or before (dir -1) this one in the cast, wrapping; the plain figure is not in the cycle. */
export function cyclePerson(id: string | undefined, dir: 1 | -1 = 1): string {
  const i = PEOPLE.findIndex((p) => p.id === id);
  if (i < 0) return PEOPLE[0].id;
  return PEOPLE[(i + dir + PEOPLE.length) % PEOPLE.length].id;
}
