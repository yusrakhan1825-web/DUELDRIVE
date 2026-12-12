# DUEL DRIVE — Online 3D Multiplayer
1. Firebase Authentication → Sign-in method → enable Anonymous.
2. Realtime Database → Rules: paste `database.rules.json` and Publish.
3. Open this folder with VS Code Live Server.
4. Upload index.html, style.css, game.js and database.rules.json to GitHub repository root.
5. GitHub Settings → Pages → Deploy from branch → main / root.
6. Both players open the same published URL. Host creates a room and shares the six-character code. Friend joins. Host starts.
Controls: W accelerate, A/D steer.
Internet required for Firebase and Three.js CDN.
Prototype note: public competitive release needs server-authoritative race validation, stronger room membership rules, rate limits and room cleanup.
