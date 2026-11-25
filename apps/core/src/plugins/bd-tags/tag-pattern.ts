/**
 * The LIKE pattern a tag is found by inside the stored JSON list (`["vip","Wholesale"]`): the tag
 * in its quotes, with the pattern characters escaped.
 */
export const tagPattern = (tag: string) => `%${JSON.stringify(tag).replace(/[\\%_]/g, char => `\\${char}`)}%`;
