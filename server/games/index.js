import { sprawlGame } from "./sprawl.js";
import { eraGame } from "./era.js";

export const GAMES = new Map();

export function registerGame(game) {
  GAMES.set(game.id, game);
}

export function getGame(id) {
  return GAMES.get(id) || null;
}

export function getGameList() {
  return [...GAMES.values()].map((g) => ({
    id: g.id,
    name: g.name,
    tagline: g.tagline,
    minPlayers: g.minPlayers,
    maxPlayers: g.maxPlayers,
    dropIn: Boolean(g.dropIn),
    supportsDaily: Boolean(g.supportsDaily),
  }));
}

registerGame(eraGame);
registerGame(sprawlGame);
