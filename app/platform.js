'use strict';
// Everything that only exists on a Steam Deck in Gaming Mode goes through here. A port to another device writes its own
// version of these; PORTING.md lists what else is tied to the Deck.
const sys = require('./system');

const onDeck = process.env.SteamDeck === '1' || !!process.env.SteamAppId;
const steam = (url) => sys.run('steam', ['-ifrunning', url], { timeout: 5000 });

module.exports = {
  // Steam's own keyboard. It types into the window like a real one, and Enter closes it.
  keyboard: (open) => (onDeck ? steam(open ? 'steam://open/keyboard?XPosition=0&YPosition=0&Width=0&Height=0&Mode=0' : 'steam://close/keyboard') : undefined),
};
