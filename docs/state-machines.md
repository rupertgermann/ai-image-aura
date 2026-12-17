# AURA workflow state

This inventory covers the browser app's stateful workflows. A workflow qualifies when an event changes which action is legal, what appears on screen, or what work still needs to finish. Form values, filters, counters, and data classifications appear only where they participate in a workflow. Each row names the code that owns the transitions.

## Generate and Autopilot

| Workflow | States and transitions | Owner |
| --- | --- | --- |
| Mode and controls | Single Shot or Autopilot. Generation and goal translation lock mode changes. The image model determines available controls and reference limits. | [Generate view](../src/views/GenerateView.tsx), [image model controls](../src/image-models/ImageModelControls.ts) |
| Local run controls | Resolve model and runtime → offer recommended, custom or fixed steps. Validate the prompt mode, dimensions, references and any adapter before submitting. Structured JSON prevents Autopilot until a natural-language mode is selected. | [Run controls](../src/generate-session/LocalImageRunControls.tsx), [request preparation](../src/local-images/LocalImageRequest.ts), [Generate view](../src/views/GenerateView.tsx) |
| Prompt expansion and reuse | Validate MOSS layout or Ideogram JSON, or expand FLUX 3 with local vision while preserving explicit boxes. FLUX 3 replay uses the saved caption after checking runtime and weights. Reusing an Ideogram caption returns to Single Shot. | [Prompt handling](../src/local-images/LocalImagePrompts.ts), [FLUX boxes](../src/local-images/FluxImageBoxes.ts), [Generate view](../src/views/GenerateView.tsx) |
| Draft and result restoration | Read the draft and migrate legacy keys. Load a stored or legacy batch while Generate remains usable. A locally committed batch or clear supersedes that read. An all-failed run retains an eligible stored batch with a usable result. | [Generate session store](../src/generate-session/GenerateSession.ts), [Generate controller](../src/generate-session/useGenerateController.ts) |
| Result replacement consent | Request Generate, Autopilot, or Clear. Unsaved successful slots trigger confirmation. Autopilot also requires confirmation of the iteration and API call budget. | [Generate view](../src/views/GenerateView.tsx) |
| Single Shot run | Idle → prepare and snapshot inputs → request generation → adopt the batch or report failure → idle. The controller guards reentry. An all-failed attempt retains a previous usable batch. | [Generate controller](../src/generate-session/useGenerateController.ts), [image workflow](../src/image-workflow/ImageWorkflow.ts) |
| Native Single Shot job | Submit → poll while the job responds → decode results or surface an error. Stop releases the browser even when server cancellation is unconfirmed. Autopilot has its own stop boundary. | [Native jobs](../src/local-images/LocalNativeJobs.ts), [Generate controller](../src/generate-session/useGenerateController.ts) |
| Partial image preview | Start a run, publish previews for that run, and clear the preview on completion. Starting another run invalidates the older run's callback. The provider stream decodes partial and final events before closing. | [Generate controller](../src/generate-session/useGenerateController.ts), [OpenAI stream reader](../src/utils/openai.ts) |
| Goal translation | Idle → request → apply prompt and cost context or report failure → idle. The UI locks the goal and prompt while translation is pending. The ledger carries over only when the run still uses the translated goal and prompt. | [Generate view](../src/views/GenerateView.tsx), [Generate controller](../src/generate-session/useGenerateController.ts) |
| Autopilot run and cancellation | Prepare inputs → show live candidates → select a result on satisfaction, limit, cancellation, or failure. A stop request takes effect at an iteration boundary. A failed run with a candidate can still return that image. | [Generate controller](../src/generate-session/useGenerateController.ts), [Autopilot adapter](../src/generate-session/runGenerateAutopilot.ts) |
| Autopilot iteration | Generate → evaluate → retain candidate → write lineage → stop or refine. Satisfaction wins over a concurrent stop after a completed evaluation. Evaluation and lineage failures can still leave a usable candidate. | [Autopilot session](../src/autopilot/AutopilotSession.ts) |
| Displayed result ownership | Empty, restored, Single Shot, or Autopilot batch. The live Autopilot candidate temporarily takes over the preview. Saving retains the displayed batch's summary, a run with no replacement retains the prior batch, and clear removes the batch. | [Generate controller](../src/generate-session/useGenerateController.ts) |
| Saving results | A successful slot starts unsaved. Individual or bulk save marks each completed slot saved. Partial failure retains progress and leaves remaining slots eligible for retry. | [Generate controller](../src/generate-session/useGenerateController.ts) |
| Result as reference | Check capacity → add the image and record its lineage source, or show why it cannot be added. A later run snapshots that source. | [Generate view](../src/views/GenerateView.tsx), [Generate controller](../src/generate-session/useGenerateController.ts) |
| Session transfer | Wait for result restoration and confirm replacement of unsaved images → snapshot draft, batch, references, and lineage → replace the session → finish or restore the snapshot. After remount, Generate consumes transferred references and applies them only if the user has yet to edit the reference selection. | [Generate session store](../src/generate-session/GenerateSession.ts), [app controller](../src/app/useAppController.ts), [Generate view](../src/views/GenerateView.tsx) |

## Editor

| Workflow | States and transitions | Owner |
| --- | --- | --- |
| Editor source and draft | No image → open source → load and repair its draft or create a base draft. The session revision guards late imports. Dirty state derives from the current and saved compositions. | [Editor session](../src/editor/useEditorSession.ts), [draft storage](../src/editor/editorDraftStorage.ts) |
| Edit history | Past, present, and future. A new edit drops redo history. Undo and redo move snapshots between the three regions. | [Layer history](../src/editor/layers.ts), [Editor session](../src/editor/useEditorSession.ts) |
| Adjustment gesture | The gesture already has explicit idle, start, and active phases. Intermediate slider changes share one undo entry. Gesture completion persists the draft. | [Editor session](../src/editor/useEditorSession.ts) |
| Layer import | Read files asynchronously → commit successful images for the current source → drain the pending import count. A source change invalidates older imports. | [Editor session](../src/editor/useEditorSession.ts) |
| Editable content | Add text or a shape → edit its content and geometry → commit to history. Validate static SVG imports before decoding. Layer effects apply before blending and composition effects apply afterward. | [Layer properties](../src/editor/LayerProperties.tsx), [SVG validation](../src/editor/svgLayerSource.ts), [layer rendering](../src/editor/renderLayerStack.ts) |
| Decomposition | Resolve the composition or one visible raster layer → render → request 2–8 layers → validate reconstruction, dimensions, alpha and decoding → hide targets and insert all layers in one undo step. Failure or a stale draft leaves the stack intact. | [Decomposition](../src/editor/layerDecomposition.ts), [native jobs](../src/local-images/LocalNativeJobs.ts), [Editor controller](../src/editor/useEditorController.ts) |
| Layer selection and transforms | Select one or more layers, resolve the primary layer, then drag, resize, rotate, or nudge eligible layers. The base layer stays anchored. | [Editor session](../src/editor/useEditorSession.ts), [Editor canvas](../src/editor/EditorCanvas.tsx), [layer operations](../src/editor/layers.ts) |
| Layer reorder | Drag a layer → enter or leave an eligible drop target → commit reorder or end the drag. | [Layer panel](../src/editor/LayerPanel.tsx) |
| Canvas image loading | Load the current source into a browser image → render on success. Source changes or unmounts discard late loads. | [Editor canvas](../src/editor/EditorCanvas.tsx) |
| Transform mask | Closed → render the target → paint or erase → apply or discard. Target changes invalidate pending work. A missing replay mask blocks Transform until repaint or explicit consent to continue without it. | [Editor view](../src/views/EditorView.tsx), [mask preparation](../src/editor/transformMask.ts) |
| Draft cleanup | Save the image and lineage before clearing the saved draft revision. A newer draft survives cleanup. Retry cleanup separately if the image was saved but the draft could not be removed. | [Draft storage](../src/editor/editorDraftStorage.ts), [app controller](../src/app/useAppController.ts) |
| AI transform and save | A shared synchronous guard admits one operation. Transform creates an AI result layer and updates draft provenance. Save renders the composition and publishes the archive result. Failure releases the guard and surfaces an error. | [Editor controller](../src/editor/useEditorController.ts), [app controller](../src/app/useAppController.ts) |

## Archive, lineage, and storage

| Workflow | States and transitions | Owner |
| --- | --- | --- |
| Archive load and retry | Load summaries → request previews as needed → fetch full assets for detail or editing. Retry a failed load. Local archive actions update the displayed collection. | [Archive hook](../src/hooks/useImageArchive.ts), [Archive view](../src/views/ArchiveView.tsx) |
| Archive selection and detail | Select or deselect within the filtered list. Open an image by ID, move through adjacent images, or close. Selection excludes IDs that no longer exist. | [Archive controller](../src/archive/useArchiveController.ts) |
| Favorite | Toggle an archive image's favorite flag, persist the metadata change, and publish it to the view. | [Archive hook](../src/hooks/useImageArchive.ts), [app controller](../src/app/useAppController.ts) |
| Archive deletion | Select IDs → confirm → delete sequentially → clean up selection or show failure. If a later deletion fails, earlier deletions may already have completed. | [Archive controller](../src/archive/useArchiveController.ts), [app controller](../src/app/useAppController.ts), [confirmation dialog](../src/components/ConfirmModal.tsx) |
| ZIP export and import | Validate assets and write v1 for raster-only selections or v2 if any stack includes text, shapes or SVG. Missing raster artwork blocks export. The import service validates the manifest, hydrates available assets, and writes images and lineage incrementally. | [Archive view](../src/views/ArchiveView.tsx), [archive transfer](../src/archive/ArchiveTransfer.ts) |
| Timeline loading and selection | Load timeline for the selected image → select an entry or report an error with retry. Cleanup invalidates late reads after a change of image. The detail dialog persists the timeline's expanded or collapsed state separately. | [Image detail](../src/components/ImageDetailModal.tsx), [timeline loader](../src/lineage/loadLineageTimeline.ts) |
| Replay, fork, and Create similar | Resolve a source and required assets → transfer into Generate or prepare the Editor → navigate. Busy destinations and unavailable inputs can block the handoff. Replay and fork already return tagged outcomes. | [Lineage navigator](../src/lineage/LineageNavigator.ts), [app controller](../src/app/useAppController.ts) |
| Archive mutation | Serialize changes per image → snapshot assets → write or remove assets and metadata → compensate on failure. Overwrites keep the latest favorite and fail if the source was deleted. A save spanning archive and lineage also attempts to restore the archive if the lineage write fails. | [Archive store](../src/archive/ArchiveStore.ts), [archive save](../src/archive/saveArchiveImage.ts) |
| Archive health | Check integrity at startup and verify the database file and tables before writes and every three minutes. On failure, pause writes and offer a read-only recovery ZIP of accessible assets. Reload to retry. | [Database checks](../src/db/ArchiveDatabase.ts), [recovery warning](../src/archive/ArchiveStorageWarning.tsx) |
| Persistence initialization and recovery | Initialize local schemas. An optional startup recovery fetches manifests, restores metadata for available assets, and reports success or failure. Archive listing also discovers orphaned image blobs. | [Persistence initializer](../src/db/AuraPersistence.ts), [app controller](../src/app/useAppController.ts), [manifest recovery](../src/archive/recoverArchiveMetadata.ts), [archive store](../src/archive/ArchiveStore.ts) |

## App and shared interactions

| Workflow | States and transitions | Owner |
| --- | --- | --- |
| Navigation and view lifetime | Persist the active view and move focus on navigation. Generate and an open Editor can remain mounted while hidden. The Editor remounts on source ID changes and Generate remounts on transfer. | [App](../src/App.tsx), [preferences](../src/app/useAppPreferences.ts), [app controller](../src/app/useAppController.ts) |
| Theme and sidebar | Resolve the theme from browser storage or system preference before rendering. The theme toggle updates the DOM and attempts to persist the choice. Sidebar collapse changes navigation labels and persists independently. | [Startup HTML](../index.html), [Sidebar](../src/components/Sidebar.tsx) |
| Reference collection and gallery | Add, remove, replace, or clear file and preview pairs. Release object URLs when removed or unmounted. The gallery opens at an index and bounds next and previous navigation. | [Reference collection](../src/references/useReferenceImageCollection.ts), [Generate view](../src/views/GenerateView.tsx), [reference image dialog](../src/components/ReferenceImageModal.tsx) |
| File drop | Enter drag target → leave or accept images on drop. Generate references and Editor imports use separate drop targets. | [Generate view](../src/views/GenerateView.tsx), [Editor controller](../src/editor/useEditorController.ts) |
| Provider credentials | Edit draft key → save or remove → publish the credential used by the selected provider. Preferences migrate legacy key names and load browser defaults. | [Settings view](../src/views/SettingsView.tsx), [provider keys](../src/app/providerKeys.ts), [preferences](../src/app/useAppPreferences.ts) |
| Local server connection | Edit → validate and save or disconnect → test the configured URL → show connected, HTTP error, or unreachable. Choose a discovered ID to inspect runtime, revisions, operations and readiness. Generate and Editor check the requested operation. | [Settings view](../src/views/SettingsView.tsx), [model discovery](../src/local-images/LocalImageCapabilities.ts) |
| MiniMax opt-in | Hide MiniMax until the user confirms authorization for the configured server in this tab. Revoking access removes it from the available routes. | [Settings](../src/views/SettingsView.tsx), [model selection](../src/app/useLocalImageModels.ts) |
| Ideogram startup | Wait up to five minutes for runtime and screening readiness. Switching models cancels the wait. An explicit startup 503 triggers another readiness check and one retry. | [Readiness](../src/local-images/LocalImageCapabilities.ts), [image requests](../src/image-workflow/LocalImageProvider.ts) |
| Local reasoning | Test the loopback server → filter for vision support when reported → select or enter a model ID → save. Missing configuration blocks local evaluation and plain FLUX 3 expansion. | [Settings](../src/views/SettingsView.tsx), [model discovery](../src/autopilot/localReasoningModels.ts), [reasoning configuration](../src/autopilot/localReasoningConfig.ts) |
| Completion notifications | Check browser permission and saved preference → request permission on opt-in → notify when a run finishes in a hidden tab. Permission readiness already has named states. | [Notification port](../src/app/CompletionNotificationPort.ts), [app controller](../src/app/useAppController.ts), [Generate controller](../src/generate-session/useGenerateController.ts) |
| Modal, animation, and focus | Open the native dialog, handle close or Escape, then restore focus. Presence keeps exiting content mounted until its animation ends. | [Modal](../src/components/Modal.tsx), [Presence](../src/components/Presence.tsx) |
| Async confirmation | Await a confirmation action while controls are busy, then close on success or surface an error and allow retry. | [Confirmation dialog](../src/components/ConfirmModal.tsx) |
| Palette keyboard navigation | Closed → open with active option → move focus, choose, or dismiss. Focus returns to the trigger after a choice or Escape. | [Palette select](../src/components/PaletteSelect.tsx) |
| Prompt clipboard feedback | Copy → show success or error → clear feedback when the image changes. | [Image detail](../src/components/ImageDetailModal.tsx) |
| Toast and download cleanup | Toasts queue, dismiss by timeout or action, and animate out. Download object URLs expire after the browser starts handling the download. | [App notifications](../src/app/useAppNotifications.ts), [Toast](../src/components/Toast.tsx), [downloads](../src/download/download.ts) |

## Decision

Give the displayed generation batch ownership of its Autopilot summary. A replacement that produces no image leaves the previous image and its summary together. A Single Shot replacement carries no Autopilot summary. The live preview names the candidate it is displaying and marks the best score separately in the thumbnail strip.

The controller holds the summary in memory alongside the batch. The saved batch format already captures the image and its lineage inputs. Reloading a batch does not reconstruct a session-only summary.

### Settled result transitions

```mermaid
stateDiagram-v2
  s0: No result
  s1: Autopilot result with summary
  s2: Restored result without summary
  s3: Single Shot result without summary
  [*] --> s0
  s0 --> s1: Autopilot produces an image
  s0 --> s2: Restore a stored batch
  s0 --> s3: Single Shot produces an image
  s1 --> s0: Clear the result
  s1 --> s3: Single Shot produces an image
  s2 --> s0: Clear the result
  s2 --> s1: Autopilot produces an image
  s2 --> s3: Single Shot produces an image
  s3 --> s0: Clear the result
  s3 --> s1: Autopilot produces an image
```

The chart omits transitions that keep the same label, including saving and failed attempts that keep the prior image. It abstracts away live previews, persistence errors, and the ordering of concurrent requests.

When changing a workflow in this inventory, keep independent lifecycles separate. A batch can be usable while a replacement fails, and goal translation can overlap a save. Where several values describe one outcome, update them together and verify the transition through the view that consumes them.

The [Autopilot browser test](../e2e/autopilot-failure.spec.ts) compares the live candidate with the best-scoring candidate, then exercises a failed replacement, saving the retained result, and replacing it with a Single Shot result.
