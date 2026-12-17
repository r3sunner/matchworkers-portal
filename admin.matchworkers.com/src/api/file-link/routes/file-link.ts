/**
 * file-link router
 *
 * GET /api/file-link?url=<stored file address>&name=<file name>
 * Used by the portal only (with its API token), after it has checked the
 * user's login. Returns a short-lived signed storage link that opens the file
 * directly from storage, under the given file name.
 */

export default {
  routes: [
    {
      method: 'GET',
      path: '/file-link',
      handler: 'file-link.sign',
      config: {
        policies: [],
      },
    },
  ],
};
