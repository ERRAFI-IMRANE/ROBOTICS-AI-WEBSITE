# Club album photos

Add photos directly to this folder, commit them, and push the repository. The next
Vite deployment scans the folder automatically; no filename list needs editing.
Supported formats: JPG/JPEG, PNG, WebP, AVIF and GIF (case-insensitive extensions).
Keep the actual filename casing unchanged and optimize large photos before adding.

The album section still picks seven unique photos in random order per page load.
All photos are included in the shared menu, Join Us, form and admin-login galleries,
as well as the existing image preloader. Development also picks up files added or
removed while Vite is running.

`src/data/albumFiles.generated.js` is generated, not manually maintained. Production
changes require a successful deployment; pushing to a branch that is not deployed
does not update the live site's files.
