# Contributing

Thanks for helping build the Maldives 3D Map.

## Set up

```bash
git clone https://github.com/siyamex/Maldives-3D-Map.git
cd Maldives-3D-Map
node scripts/serve.mjs      # http://localhost:5199/
```

Edit files in `src/` and refresh the browser.

## Before you open a pull request

- The page loads with no errors in the browser console.
- You tried both map view and seaplane mode.
- Visual changes include before and after screenshots.
- You noted the frame rate and your GPU if the change affects rendering. The project targets integrated graphics.
- One topic per pull request.

## Code style

- Plain JavaScript ES modules, two-space indent, single quotes, semicolons.
- Distances are in metres. `+x` is east, `-z` is north.
- Reuse materials and geometry, and use instancing for repeated objects.
- Dispose of geometry when a streamed tile unloads.
- Shaders that should match the haze and cloud shadows go through `withAtmosphere()`.

## Data rules

- **Do not copy or trace data from Google Maps, Apple Maps or other sources whose terms forbid it.**
- State the source and licence of any new data, model, texture or sound.
- Only commit a new raw download in `data_raw/` when you also commit the processed result. Never commit API keys.
- Code contributions are accepted under the MIT licence.

## Reporting bugs

Open an issue with the island or atoll name, a screenshot, your browser and your GPU.
