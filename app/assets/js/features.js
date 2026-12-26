/**
 * The PlayClan game server has closed. The code that depended on it stays in the launcher;
 * set a switch to true to bring that part back.
 */
module.exports = Object.freeze({
    playClanLogin: false,
    shop: false,
    events: false,
    serverStatus: false,
    socialLinks: false,
    // Joining the server on startup, and protecting the account's IP address on it.
    // While false, PlayClan is also removed from the player's in-game server list.
    serverConnect: false
})
