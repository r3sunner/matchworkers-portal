/**
 * file-link controller
 *
 * Private documents: files in the storage bucket are private. The portal
 * checks the user's login, then asks here for a signed link (valid for
 * AWS_SIGNED_URL_EXPIRES seconds, 300 by default) so the browser loads the
 * file straight from storage instead of through the portal server.
 * The link also carries the file name the browser should use when the file
 * is downloaded (e.g. "CA-1234 Full Candidate Profile.pdf").
 */

const MAX_NAME = 150;

// Keeps a file name safe for a Content-Disposition header: no path parts,
// quotes or control characters; ends in the file's own extension.
function cleanName(raw: unknown, file: { name?: string; ext?: string }): string {
  const ext = String(file?.ext || '').replace(/[^a-zA-Z0-9.]/g, '');
  let name = String(raw || '').trim() || String(file?.name || '').trim() || `file${ext}`;
  name = name
    .replace(/[\u0000-\u001f\u007f"\\/:*?<>|;=]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME);
  if (!name) name = `file${ext}`;
  if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name = `${name}${ext}`;
  return name;
}

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_');
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// The stored address without any signature query string.
function storedUrl(raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.startsWith('/')) return value.split('?')[0];
  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '';
  }
}

export default {
  async sign(ctx) {
    const url = storedUrl(ctx.query?.url);
    if (!url) return ctx.badRequest('url is required');

    const file = await strapi.db.query('plugin::upload.file').findOne({
      where: { url },
      select: ['id', 'name', 'hash', 'ext', 'mime', 'url', 'provider', 'size'],
    });
    if (!file) return ctx.notFound('File not found');

    const name = cleanName(ctx.query?.name, file);
    const provider: any = strapi.plugin('upload')?.provider;

    // Files kept on this server (local uploads) have no signed link: the
    // portal keeps passing those through itself.
    if (file.provider !== 'aws-s3' || typeof provider?.getSignedUrl !== 'function') {
      ctx.body = { url: null, name, mime: file.mime || null };
      return;
    }

    const signed = await provider.getSignedUrl(file, {
      ResponseContentDisposition: contentDisposition(name),
      ...(file.mime ? { ResponseContentType: file.mime } : {}),
    });
    const signedUrl = signed?.url && signed.url !== file.url ? signed.url : null;

    ctx.set('Cache-Control', 'no-store');
    ctx.body = { url: signedUrl, name, mime: file.mime || null };
  },
};
