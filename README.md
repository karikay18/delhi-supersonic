# Delhi Supersonic

Fly a Su-57 at Mach 1 over Delhi, in the browser. By day, dusk, night or dawn.

Everything is made in code: the jet, the city, the monuments, the textures and the sounds. There are no downloaded models, maps or images.

## Fly it locally

```sh
npm install
npm run dev     # http://localhost:5180
npm test        # flight physics tests
npm run build
```

New pilots get a 12-step lesson, in English and Hinglish, that ends with "READY TO FLY".

## Controls

| Key | Action |
|---|---|
| S / W | Pull up / push down |
| A / D | Roll |
| Q / E | Rudder |
| R / F | Throttle up / down |
| Tab | Afterburner |
| G, V, B | Gear, flaps, airbrake |
| Space | Wheel brakes |
| 1–9, C | Cameras |
| T | Time of day |
| N, M, P | HUD, mute, pause |

## How it works

- `src/physics.js`: 6-degree-of-freedom flight model at 120 Hz, with fly-by-wire
- `src/plan.js`: the plan of Delhi, written in code: districts, roads, parks and the Yamuna
- `src/world.js`: ground, buildings, street lights, traffic and trees, streamed around the jet
- `src/landmarks.js`: 15 landmarks, including Qutub Minar, India Gate, the Red Fort and the Lotus Temple
- `src/jet.js`: the aircraft, with moving control surfaces, landing gear and nozzles
- `src/audio.js`: engine, sonic boom and radio, synthesised with Web Audio

Built with [three.js](https://threejs.org) and Vite, using Claude Opus 5.6 in Claude Code.

## Good to know

This is a game, not a map or a trainer. Landmarks are at approximately their real positions, but ordinary streets and buildings are generated, and the flight model is an approximation. It is not affiliated with any aircraft maker, air force or government. It runs best on a computer with a keyboard and a recent GPU.

## License

[MIT](LICENSE)
