# Move media: TDD evidence

Source: user journey derived during this task.

| User journey | Guarantee | Test | Result |
|---|---|---|---|
| Move a photo/video to a selected folder | File appears in destination and no longer exists in source | `moves media into selected destination folder` | PASS |
| Avoid accidental data loss | Existing destination file is never overwritten | `does not overwrite an existing file in selected destination` | PASS |
| Choose a valid destination | Missing folder, identical source/destination, and blank destination fail safely | Three validation tests in `test/move-file.test.js` | PASS |
| Move again | Saved destination is reused; no folder dialog is needed | `test/move-destination.test.js` | PASS |

RED: `npm test` failed because `moveFile` did not exist.

GREEN: `npm test` passed 7/7 after destination reuse was added.

Coverage: `npm run test:coverage` reports 88.89% lines, 88.89% branches, and 100% functions for `move-file.js`. Cross-volume (`EXDEV`) fallback remains untested because it requires separate filesystem volumes.
