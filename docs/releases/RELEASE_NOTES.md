# Ruckus Mount Builder 1.0.1

- Fixes "The part cannot be built with these sizes" on start-up with "Cannot find package ... manifold-3d": the
  packaged app now loads its 3D engine straight from its own unpacked files, so the part builds and exports again.
