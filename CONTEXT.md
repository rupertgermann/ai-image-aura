# Context — AURA AI

Glossary of the domain language used across this repo. Definitions only — no
implementation details. When code or docs name one of these concepts, use the
term exactly as defined here; don't drift to the listed synonyms-to-avoid.

## Image model

A model that generates images, edits artwork or separates an image into
layers. Generate and Editor offer models according to the requested operation.
Saved history retains the identity of the model used for that step.

See [Supported models](README.md#supported-models) for the available choices.

`gpt-image-2`, `gpt-image-2.5-flare`, and `gpt-image-2.5-sunburst` are retired
image models that can appear in saved history.

- Avoid calling it the "engine", "the AI", or "backend" — those are vaguer.
- Distinct from **provider**: the model is the user-facing choice; the provider
  is who hosts it.

## Provider

The service or user-run server that hosts a model. Hosted providers authenticate
with an API key; the **Local server** is reached at a user-configured server URL
without a key. Every model — image or reasoning — belongs to exactly one provider.

Current values: **OpenAI**, **Google**, **Local server**.

- OpenAI and Google each use an API key held locally in the browser. The Local
  server URL is also held locally in the browser.
- A run that mixes models from two providers needs both providers configured.

## Local server

A user-run service that provides one or more local image models. It can expose
different operations for each model, including generation, reference edits,
painted masks and layer decomposition.

## Preset

A named installation choice for a local model and its companion files.
Different presets may share an image model ID, as with Qwen Base and Turbo or
the three Ideogram runtimes.

## Local model route

The image model a local server exposes under a specific ID, together with its
readiness, runtime, weight revision and available operations.

## Reasoning model

The model Autopilot uses to turn a goal into a prompt, evaluate an image and
refine the prompt. Each run pairs an image model with a compatible
[reasoning model](README.md#autopilot-reasoning-models).

## Local vision model

A reasoning model served on the user's own machine that accepts both images
and text. It can evaluate Autopilot results and expand FLUX 3 prompts, including
those supplied outside Autopilot.

## Effective caption

The caption used for image generation after any prompt expansion or structured
layout processing. The original prompt remains available separately.

## Local run

The record of a local generation or edit. It can include the effective caption,
input order, runtime and weight revisions, sampling options and actual parameters
for an individual result.

## Reference image

An optional input image supplied alongside the prompt to guide generation or
editing. Distinct from the **source image** in the Editor (the canvas being
transformed), which is always the first image sent on an edit.

## Generation batch

The set of result slots produced by one Generate run. A generation batch uses
one prompt, image model, control set, and reference image snapshot, even when
some slots succeed and others fail.

## Batch result

One slot in a **generation batch**. A batch result may be a generated image or a
slot-level failure. Saving a successful batch result creates its own archive
image and lineage step while preserving the full run inputs.

## Actual parameters

Provider- or workflow-reported facts about a completed generated image, such as
the provider-rewritten prompt, applied size or quality, and elapsed generation
time. Distinct from requested generation settings, which are what the user asked
for before the provider processed the run. Actual parameters are recorded only
when reported or measured; do not infer missing provider values.

## Lineage

The saved creative history of an image, including its origins, edits,
Autopilot iterations and branches.

## Lineage step

One recorded event in a lineage. A step can retain the prompt, model,
references, settings and result needed to inspect or replay that event.

## Replay

Restoring a recorded step and its available inputs in Generate or Editor.
A fork starts a new branch of saved history from a chosen step.

## Favorite

A user-marked archive image kept easy to find with the Archive favorites filter.
It is a lightweight flag on an archive image, not a named collection.

## Image layer

A user-controlled image element that participates in the Editor composition as
part of the visible artwork and has stable identity within a layer stack.
Distinct from a **reference image**, which guides generation or editing without
becoming part of the visible composition, and from a **lineage step**, which
records creative history.

## Raster image layer

An image layer whose content is bitmap artwork. Base layers, raster uploads,
AI results and decomposed layers are raster image layers.

## Text layer

A layer with editable wording, font family, size and color.

## Shape layer

A rectangle or ellipse with editable dimensions, fill and stroke.

## SVG layer

An uploaded layer that retains static vector artwork so it can be rendered at
the layer's current size.

## Layer decomposition

An Editor operation that separates the visible composition or one selected
visible raster layer into multiple editable raster layers with transparency.
The complete set replaces the visible target as one undoable change.

## AI result layer

A raster image layer created from the result of an AI transform in the Editor.
It is added to the layer stack without destroying the AI transform target.
Distinct from an **AI edit** lineage step, which records creative history.

## AI transform target

The selected visible artwork or visible composition sent for an AI edit.
Distinct from **reference images** and composition context, which guide the AI
transform without defining the target layer content.

## Transform mask

A painted region that limits an AI edit and can be saved with its lineage step. Painted areas are editable
by the image model; unpainted areas should remain protected. A transform mask is
drawn over the AI transform target, not the whole Editor composition, and is
distinct from **reference images** and composition context.

## Uploaded layer

A raster image layer or SVG layer created from a file the user adds to the visible
Editor composition. Distinct from a **reference image**, which guides generation
or editing without becoming part of the visible artwork.

## Layer selection

The image layer or layers currently targeted by Editor layer operations. A layer
selection may include multiple layers for shared actions, while direct transform
handles target one primary non-base layer.

## Layer transform

The position, scale, and rotation of a non-base image layer within the Editor
composition. Distinct from a **composition adjustment**, which changes the
combined visual output.

## Base layer

The raster image layer created from the archive image opened in the Editor. It
anchors the layer stack, defines the composition bounds, and remains part of
every Editor composition.

## Layer stack

The ordered set of image layers that make up an editable Editor composition.
Distinct from the flattened image saved for browsing, sharing, and lineage
preview.

## Editor composition

The visible artwork produced by combining the layer stack and composition
adjustments. Its real pixel bounds are defined by the base layer, even when the
Editor displays it at a scaled screen size.

## Layered image

An archive image that has an editable layer stack in addition to its flattened
image. Its layer stack and composition adjustments are durable archive data, so
it can be reopened as editable artwork rather than only as a single flat source
image.

## Editor draft

Unsaved Editor work for an archive image. An Editor draft may include a layer
stack and the facts of its latest AI transform, but it is distinct from a
**layered image** until the user saves it.

## Dirty draft

An Editor draft whose layer stack or composition adjustments differ from the
last saved state of the archive image.

## Edit history

The undoable and redoable sequence of changes inside an active Editor draft.
Distinct from an **Editor draft**, which may persist across reloads, and from
**lineage**, which records saved creative history across archive images.

## Composition adjustment

A visual adjustment applied to the Editor composition as a whole after the layer
stack is combined. It remains editable on a layered image and is distinct from
image-layer properties such as visibility, opacity, order, and transform.
