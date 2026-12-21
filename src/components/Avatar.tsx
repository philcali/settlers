import { useState } from 'react';
import type { PlayerId } from '../types';

/**
 * Player avatar. Looks for `assets/avatars/<player>.png` and quietly hides itself
 * when the file is missing, so the UI works before (or without) the artwork.
 */
export function Avatar({ player, size = 22 }: { player: PlayerId; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <img
      className="avatar"
      src={`${import.meta.env.BASE_URL}assets/avatars/${player}.png`}
      alt=""
      width={size}
      height={size}
      onError={() => setBroken(true)}
    />
  );
}
