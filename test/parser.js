/**
 * Utility for stripping hidden zero-width characters and collapsing extra whitespace.
 */
export function cleanText(str) {
    if (!str) return '';
    return str
        .replace(/[\u200B-\u200D\uFEFF\u2060-\u206F\u2062]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Parser class for analyzing the HTML structure of an eBay product page.
 * Provides methods for extracting key fields as well as tag inspection tools
 * for researching selectors and debugging custom parsing algorithms.
 */
export class ProductParser {
    /**
     * Primary method: parses full structured product details from a product page.
     * @param {Object} page - Puppeteer page instance
     * @returns {Promise<Object>} Structured product data object
     */
    static async parseProduct(page) {
        return await page.evaluate(() => {
            const clean = (str) => {
                if (!str) return '';
                return str
                    .replace(/[\u200B-\u200D\uFEFF\u2060-\u206F\u2062]/g, '')
                    .replace(/\s+/g, ' ')
                    .trim();
            };

            // 1. PRODUCT TITLE
            const titleEl = 
                document.querySelector('h1.x-item-title__mainTitle span.ux-textspans') ||
                document.querySelector('h1.x-item-title__mainTitle') ||
                document.querySelector('h1[class*="title"]') ||
                document.querySelector('h1');
            const title = clean(titleEl ? titleEl.textContent : '');

            // 2. PRICE AND CURRENCY
            const priceEl = 
                document.querySelector('.x-price-primary .ux-textspans') ||
                document.querySelector('.x-price-primary') ||
                document.querySelector('.x-bin-price__content .ux-textspans') ||
                document.querySelector('[itemprop="price"]');
            const price = clean(priceEl ? priceEl.textContent : '');

            // Approximate price in secondary currency (if present)
            const approxPriceEl = document.querySelector('.x-price-approx .ux-textspans');
            const approxPrice = clean(approxPriceEl ? approxPriceEl.textContent : '');

            // 3. ITEM CONDITION
            const conditionEl = 
                document.querySelector('.x-item-condition-text .ux-textspans') ||
                document.querySelector('.x-item-condition-value') ||
                document.querySelector('[data-testid="x-item-condition"]');
            const condition = clean(conditionEl ? conditionEl.textContent : '');

            // 4. AVAILABILITY / QUANTITY
            const qtyEl = 
                document.querySelector('.d-quantity__availability .ux-textspans') ||
                document.querySelector('.d-quantity__availability') ||
                document.querySelector('[data-testid="d-quantity__availability"]');
            const availability = clean(qtyEl ? qtyEl.textContent : '');

            // 5. SHIPPING
            const shippingContainer = 
                document.querySelector('.ux-labels-values--shipping') ||
                document.querySelector('[data-testid="ux-labels-values--shipping"]');
            let shipping = '';
            if (shippingContainer) {
                const boldSpans = Array.from(shippingContainer.querySelectorAll('.ux-textspans'))
                    .map(s => clean(s.textContent))
                    .filter(Boolean);
                shipping = boldSpans.join(' ');
            }
            if (!shipping) {
                const altShipping = document.querySelector('.ux-labels-values--shipping .ux-textspans--BOLD');
                shipping = clean(altShipping ? altShipping.textContent : '');
            }

            // 6. RETURNS
            const returnsEl = 
                document.querySelector('.ux-labels-values--returns .ux-textspans') ||
                document.querySelector('.ux-labels-values--returns');
            const returnsPolicy = clean(returnsEl ? returnsEl.textContent : '');

            // 7. SELLER
            const sellerNameEl = 
                document.querySelector('.x-sellercard-atf__info__about-seller a span.ux-textspans') ||
                document.querySelector('.x-sellercard-atf__info__about-seller a') ||
                document.querySelector('[data-testid="str-seller-card"] a');
            const sellerName = clean(sellerNameEl ? sellerNameEl.textContent : '');

            const feedbackScoreEl = document.querySelector('.x-sellercard-atf__info__about-seller .ux-textspans--SECONDARY');
            const feedbackScore = clean(feedbackScoreEl ? feedbackScoreEl.textContent : '');

            const positiveFeedbackEl = document.querySelector('.x-sellercard-atf__data-item .ux-textspans');
            const positiveFeedback = clean(positiveFeedbackEl ? positiveFeedbackEl.textContent : '');

            // 8. ITEM SPECIFICS
            // Extract all "Attribute Name -> Value" pairs
            const itemSpecifics = {};
            const specificSections = document.querySelectorAll('.ux-layout-section-evo__col, .ux-labels-values--itemSpecifics, [data-testid="ux-layout-section-evo"]');
            
            specificSections.forEach(section => {
                const labels = section.querySelectorAll('.ux-labels-values__labels');
                const values = section.querySelectorAll('.ux-labels-values__values');
                
                labels.forEach((labelEl, idx) => {
                    const labelText = clean(labelEl.textContent).replace(/:$/, '');
                    const valueEl = values[idx];
                    const valueText = clean(valueEl ? valueEl.textContent : '');
                    if (labelText && valueText) {
                        itemSpecifics[labelText] = valueText;
                    }
                });
            });

            // 9. MEDIA AND LINKS FROM PRODUCT GALLERY
            const images = new Set();
            const galleryLinks = new Map();
            const gallerySelector = [
                '.ux-image-filmstrip-carousel',
                '.ux-image-carousel',
                '.ux-image-filmstrip-carousel-item',
                '.ux-image-carousel-item',
                '.x-photos',
                '#vi_main_img_fs',
            ].join(',');
            const galleryRoots = Array.from(document.querySelectorAll(gallerySelector));

            const getMediaType = (url, hint = '') => {
                const value = `${hint} ${url}`.toLowerCase();
                if (/\.(mp4|m4v|mov|webm|avi|mkv|m3u8|mpd)(?:$|[?#])/.test(value) || /\bvideo\b|video\//.test(value)) {
                    return 'video';
                }
                if (/\.(pdf|ppt|pptx|pps|ppsx|odp|key)(?:$|[?#])/.test(value)) {
                    return 'presentation/document';
                }
                if (/\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:$|[?#])/.test(value) || /image\//.test(value)) {
                    return 'image';
                }
                return 'link';
            };

            const addGalleryLink = (rawUrl, hint = '') => {
                if (!rawUrl || rawUrl.startsWith('#') || rawUrl.startsWith('javascript:')) return;
                let url;
                try {
                    url = new URL(rawUrl, document.baseURI).href;
                } catch {
                    return;
                }
                if (!/^https?:/i.test(url)) return;
                if (!galleryLinks.has(url)) {
                    galleryLinks.set(url, { type: getMediaType(url, hint), url });
                } else if (galleryLinks.get(url).type === 'link') {
                    galleryLinks.get(url).type = getMediaType(url, hint);
                }
            };

            const addSrcSet = (srcset, hint = '') => {
                if (!srcset) return;
                srcset.split(',').forEach((candidate) => {
                    const url = candidate.trim().split(/\s+/)[0];
                    addGalleryLink(url, hint);
                });
            };

            galleryRoots.forEach((root) => {
                root.querySelectorAll('a[href]').forEach((link) => addGalleryLink(link.getAttribute('href')));
                root.querySelectorAll('img').forEach((img) => {
                    const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-zoom-src');
                    if (src && !src.includes('s-l64') && !src.includes('icon')) {
                        const highResSrc = src.replace(/s-l\d+\./, 's-l1600.');
                        images.add(highResSrc);
                        addGalleryLink(highResSrc, 'image');
                    }
                    addSrcSet(img.getAttribute('srcset'), 'image');
                });
                root.querySelectorAll('source, video, audio, track, iframe, embed, object, picture').forEach((element) => {
                    const hint = element.getAttribute('type') || element.tagName.toLowerCase();
                    ['src', 'data', 'poster'].forEach((attribute) => {
                        addGalleryLink(element.getAttribute(attribute), hint);
                    });
                    addSrcSet(element.getAttribute('srcset'), hint);
                });
                root.querySelectorAll('[href], [src], [data-src], [data-url], [data-video], [data-file], [data-zoom-src], [poster]').forEach((element) => {
                    ['href', 'src', 'data-src', 'data-url', 'data-video', 'data-file', 'data-zoom-src', 'poster'].forEach((attribute) => {
                        addGalleryLink(element.getAttribute(attribute), `${element.tagName.toLowerCase()} ${attribute}`);
                    });
                });
            });

            // Main product image
            const mainImg = 
                document.querySelector('.ux-image-filmstrip-carousel-item img') ||
                document.querySelector('.ux-image-carousel-item img') ||
                document.querySelector('#icImg') ||
                document.querySelector('.x-item-main-image-atf img');
            if (mainImg && mainImg.src) {
                images.add(mainImg.src);
                addGalleryLink(mainImg.src, 'image');
            }

            // Fallback image collection when gallery container markup is unrecognized
            const carouselImgs = document.querySelectorAll('.ux-image-filmstrip-carousel-item img, .ux-image-carousel-item img');
            carouselImgs.forEach(img => {
                const src = img.getAttribute('src') || img.getAttribute('data-src');
                if (src && !src.includes('s-l64') && !src.includes('icon')) {
                    // Upgrade image resolution using eBay URL template (s-l500 -> s-l1600)
                    const highResSrc = src.replace(/s-l\d+\./, 's-l1600.');
                    images.add(highResSrc);
                }
            });

            // 10. CATEGORIES (BREADCRUMBS)
            const breadcrumbs = [];
            const bcElements = document.querySelectorAll('.breadcrumbs ul li a, nav.breadcrumbs a');
            bcElements.forEach(el => {
                const text = clean(el.textContent);
                if (text) breadcrumbs.push(text);
            });

            // 11. ITEM ID
            let itemId = '';
            const match = window.location.href.match(/\/itm\/(\d+)/);
            if (match) itemId = match[1];

            return {
                url: window.location.href,
                itemId,
                title,
                price,
                approxPrice,
                condition,
                availability,
                shipping,
                returnsPolicy,
                seller: {
                    name: sellerName,
                    score: feedbackScore,
                    positivePercent: positiveFeedback,
                },
                breadcrumbs,
                itemSpecifics,
                images: Array.from(images),
                galleryLinks: Array.from(galleryLinks.values()),
            };
        });
    }

    /**
     * Parses seller description ("Item description from the seller" block).
     * The description lives inside iframe#desc_ifr, so it requires access via the Frame API.
     * Scroll the description block into view before calling so the lazy-loaded iframe loads.
     * @param {Object} page - Puppeteer page instance
     * @returns {Promise<Object>} Object containing description text, HTML, and structured table data
     */
    static async parseDescription(page) {
        try {
            // Scroll to the description block so the lazy-loaded iframe starts loading
            await page.evaluate(() => {
                const descBlock = document.querySelector('.d-item-description, [data-testid="d-item-description"]');
                if (descBlock) {
                    descBlock.scrollIntoView({ block: 'center', behavior: 'smooth' });
                }
            });

            // Wait for the iframe to load after scrolling
            await new Promise(resolve => setTimeout(resolve, 3000));

            // Locate the description iframe
            const frameHandle = await page.$('iframe#desc_ifr');
            if (!frameHandle) {
                console.log('⚠️  iframe#desc_ifr не знайдено на сторінці.');
                return { text: '', html: '' };
            }

            const frame = await frameHandle.contentFrame();
            if (!frame) {
                console.log('⚠️  Не вдалося отримати вміст iframe опису.');
                return { text: '', html: '' };
            }

            // Wait for the iframe body to load
            await frame.waitForSelector('body', { timeout: 10000 }).catch(() => {});

            const description = await frame.evaluate(() => {
                const body = document.body;
                if (!body) return { text: '', html: '' };

                const clean = (str) => {
                    if (!str) return '';
                    return str
                        .replace(/[\u200B-\u200D\uFEFF\u2060-\u206F\u2062]/g, '')
                        .replace(/\s+/g, ' ')
                        .trim();
                };

                /**
                 * Recursively traverses the DOM tree and converts HTML structure
                 * into formatted plain text while preserving line breaks.
                 * Block tags (p, div, br, h1-h6, li, tr) -> \n
                 * Inline tags (span, a, b, i, strong, em) -> no line break
                 */
                function htmlToFormattedText(node) {
                    if (!node) return '';

                    // Text node — return text content as-is
                    if (node.nodeType === Node.TEXT_NODE) {
                        return node.textContent.replace(/[\u200B-\u200D\uFEFF]/g, '');
                    }

                    // Skip non-element nodes, scripts, styles, and noscript
                    if (node.nodeType !== Node.ELEMENT_NODE) return '';
                    const tag = node.tagName;
                    if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(tag)) return '';

                    // Block tags that introduce line breaks
                    const blockTags = new Set([
                        'P', 'DIV', 'BR', 'HR',
                        'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
                        'LI', 'TR', 'DT', 'DD',
                        'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE',
                        'HEADER', 'FOOTER', 'FIGCAPTION',
                        'UL', 'OL', 'DL', 'TABLE', 'THEAD', 'TBODY',
                    ]);

                    const isBlock = blockTags.has(tag);
                    let result = '';

                    // BR — line break without child traversal
                    if (tag === 'BR') return '\n';

                    // HR — horizontal divider
                    if (tag === 'HR') return '\n———\n';

                    // Bullet marker for list items
                    if (tag === 'LI') result += '• ';

                    // Recursively traverse child nodes
                    for (const child of node.childNodes) {
                        result += htmlToFormattedText(child);
                    }

                    // Wrap block elements with line breaks
                    if (isBlock && result.length > 0) {
                        result = '\n' + result.trimEnd() + '\n';
                    }

                    return result;
                }

                // Produce formatted plain text
                let formattedText = htmlToFormattedText(body);

                // Normalize whitespace and collapse excessive blank lines (3+ -> 2)
                formattedText = formattedText
                    .replace(/[^\S\n]+/g, ' ')       // spaces/tabs (not \n) -> single space
                    .replace(/\n{3,}/g, '\n\n')       // 3+ newlines -> 2
                    .replace(/^\n+/, '')               // trim leading newlines
                    .replace(/\n+$/, '')               // trim trailing newlines
                    .trim();

                // Extract structured key/value pairs from description tables
                const descriptionData = {};

                // Specification tables inside description
                const tables = body.querySelectorAll('table');
                tables.forEach((table, tIdx) => {
                    const rows = table.querySelectorAll('tr');
                    rows.forEach(row => {
                        const cells = row.querySelectorAll('td, th');
                        if (cells.length >= 2) {
                            const key = clean(cells[0].textContent);
                            const value = clean(cells[1].textContent);
                            if (key && value) {
                                descriptionData[key] = value;
                            }
                        }
                    });
                });

                return {
                    text: formattedText,
                    html: body.innerHTML.trim(),
                    structuredData: descriptionData,
                };
            });

            return description;
        } catch (err) {
            console.log('⚠️  Помилка парсингу опису товару:', err.message);
            return { text: '', html: '', structuredData: {} };
        }
    }

    /**
     * Debugging utility: decomposes DOM tags into a hierarchical tree.
     * Breaks down the given selector/container into tag, class, and depth tokens.
     * @param {Object} page - Puppeteer page
     * @param {string} containerSelector - Selector to inspect (e.g., 'h1', '.ux-layout-section-evo', '.x-price-primary')
     * @param {number} maxDepth - Maximum traversal depth (default 5)
     */
    static async inspectTagHierarchy(page, containerSelector, maxDepth = 5) {
        return await page.evaluate((selector, depthLimit) => {
            const root = document.querySelector(selector);
            if (!root) return { error: `Елемент за селектором "${selector}" не знайдено.` };

            const tokens = [];

            function traverse(node, currentDepth) {
                if (!node || currentDepth > depthLimit) return;
                if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG'].includes(node.tagName)) return;

                const tag = node.tagName ? node.tagName.toLowerCase() : '#text';
                const classes = node.className && typeof node.className === 'string' ? node.className.trim() : '';
                
                // Direct text content of leaf nodes
                const directText = Array.from(node.childNodes)
                    .filter(c => c.nodeType === Node.TEXT_NODE)
                    .map(c => c.textContent.trim())
                    .filter(Boolean)
                    .join(' ');

                tokens.push({
                    depth: currentDepth,
                    tag,
                    classes: classes || null,
                    attributes: {
                        id: node.id || undefined,
                        role: node.getAttribute('role') || undefined,
                        itemprop: node.getAttribute('itemprop') || undefined,
                    },
                    text: directText || null,
                    childrenCount: node.children ? node.children.length : 0,
                });

                if (node.children) {
                    for (const child of Array.from(node.children)) {
                        traverse(child, currentDepth + 1);
                    }
                }
            }

            traverse(root, 0);
            return {
                selector,
                totalNodes: tokens.length,
                tokens,
            };
        }, containerSelector, maxDepth);
    }

    /**
     * Searches for tags matching a text pattern (e.g., locating price or title elements).
     * Helps quickly identify which element wraps target content.
     * @param {Object} page - Puppeteer page
     * @param {string} keyword - Word or text fragment to search for
     */
    static async findTagsByText(page, keyword) {
        return await page.evaluate((textToFind) => {
            const results = [];
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let node;

            while ((node = walker.nextNode())) {
                const text = node.textContent.trim();
                if (text && text.toLowerCase().includes(textToFind.toLowerCase())) {
                    const parent = node.parentElement;
                    if (parent && !['SCRIPT', 'STYLE'].includes(parent.tagName)) {
                        results.push({
                            tag: parent.tagName.toLowerCase(),
                            className: parent.className || '',
                            id: parent.id || '',
                            matchedText: text.substring(0, 100),
                            path: parent.tagName.toLowerCase() + (parent.className ? '.' + String(parent.className).trim().replace(/\s+/g, '.') : ''),
                        });
                    }
                }
                if (results.length >= 10) break; // limit to top 10 matches
            }

            return results;
        }, keyword);
    }
}