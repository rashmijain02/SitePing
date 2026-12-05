/** `owner/name`: letters, digits, `-`, `_` and `.`, without the `.git` of a clone URL. */
export const GITEA_REPOSITORY_PATTERN = /^[\w.-]+\/(?![\w.-]*\.git$)[\w.-]+$/;

/**
 * Page size when listing issues, comments or labels. Gitea caps every list
 * at its `MAX_RESPONSE_ITEMS` setting, 50 by default: a larger `limit` is
 * answered with 50 items, which would read as the last page.
 */
export const GITEA_PAGE_SIZE = 50;

/** Colour of a label the tracker creates because the repository lacks it. */
export const GITEA_DEFAULT_LABEL_COLOR = "#ededed";

/** A label colour Gitea accepts: `#` and six hex digits. */
export const GITEA_LABEL_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
