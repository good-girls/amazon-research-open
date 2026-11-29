import * as cheerio from 'cheerio';
import { createPageParsers } from '../browser/parser-core.js';

// Parsing is deliberately offline: only the supplied HTML is inspected.
const parsers = createPageParsers(html => {
  const $ = cheerio.load(typeof html === 'string' ? html : '');
  const root = $.root()[0];
  const nodeText = node => {
    if (!node) return '';
    if (node.type === 'text') return node.data || '';
    if (node.type === 'comment') return '';
    const value = (node.children || []).map(nodeText).join('');
    return /^(?:br|p|div|li|tr|td|th|h[1-6]|section)$/.test(node.name || '') ? ` ${value} ` : value;
  };
  return {
    root,
    all: (selector, scope) => (scope ? $(scope).find(selector) : $(selector)).toArray(),
    text: nodeText,
    attr: (node, name) => node ? $(node).attr(name) : undefined
  };
});

export const parseProductHtml = parsers.parseProductHtml;
export const parseSearchHtml = parsers.parseSearchHtml;
export const parseReviewsHtml = parsers.parseReviewsHtml;
export const detectBlocked = parsers.detectBlocked;
