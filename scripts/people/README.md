# The people

`public/people` holds the 20 people who play SetView's actors and the 41 things they do, each done by a man and by a
woman. All of it comes from the [Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox)
(MIT; the notice is `public/people/LICENSE.txt` and has to ship with the files): people modeled from life, and movement
captured from performers. The scripts here make the folder from the library. Nobody needs them to run or build SetView.

| File | What it holds |
| --- | --- |
| `cast.json` | who is in it: SetView's id and label, the library's name, and the library's commit |
| `moves.json` | what they do: which performance, and which part of it |
| `fetch.py`, `textures.py`, `read_fbx.py`, `build.py` | the four steps below |
| `rig.py`, `clips.py`, `poses.py`, `glb.py` | the skeleton; cutting and packing movement; poses the library does not have; writing a body |

## Rebuilding

Needs Python 3 with numpy and Pillow, Blender (made with 5.2), and about 1.5 GB in a folder outside the repository. It
takes a few minutes, most of them downloading.

```sh
W=/path/to/an/empty/folder
python3 scripts/people/fetch.py $W
python3 scripts/people/textures.py $W
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P scripts/people/read_fbx.py -- $W
python3 scripts/people/build.py $W public/people
```

After a change to `moves.json`, `clips.py` or `poses.py` only the movements have to be made again:
`python3 scripts/people/build.py $W public/people moves`.

## Changing something

- **Another person:** a line in `cast.json` and one in `src/people.ts` (same id; `m-` or `w-` says which body and which
  movements), then all four steps. In the library every man has the same skeleton and so does every woman (`build.py`
  checks it): any movement plays on anybody of that body as it is.
- **Another action:** a line in `moves.json` and one in `src/movement.ts` (`ACTIONS`), then steps 1, 3 and 4.
- Look at the result with `npm run dev -- --config vite.http.config.ts` and `test/people-smoke.html?sheet=actions` (or
  `stances`, `walk`, `cast`), then run `npm run test:unit -- people personRenderer movement` and
  `npm run smoke:headless -- people`.

## What was done to the library's files

- One color picture per material as WebP, 1024 px for body and head and 512 px for the rest. The normal and specular maps
  are left out: SetView draws matte (Lambert) for the headset's frame rate.
- 59 bones. The rest of the face, beyond eyes, lids and jaw, hands its weight to the head.
- A movement is cut where its end meets its beginning, and thinned to the frames and bones it needs. Someone who stands,
  or sits, stays on the actor's mark; a walk keeps its speed, so that the feet hold the floor.
- Leaning, pointing, reaching, hands on hips (the men's), sitting cross-legged or in a car and lying have no performance in the
  library. `poses.py` puts arms and legs where they belong on top of a captured performance, so those people breathe and
  shift too, and lays the body on the floor by its real surface.
