// ==UserScript==
// @name         Lofter 图片更新检测器
// @namespace    https://github.com/Rurila/LofGuard
// @version      1.0
// @description  检测 Lofter 标签页最新内容是否为图片，发现新图片时播放声音提醒
// @author       Rurila
// @match        https://www.lofter.com/tag/*
// @match        http://www.lofter.com/tag/*
// @match        https://lofter.com/tag/*
// @match        http://lofter.com/tag/*
// @match        https://*.lofter.com/tag/*
// @match        http://*.lofter.com/tag/*
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    const CHECK_INTERVAL = 5000; // 轮询间隔（毫秒）
    const REFRESH_INTERVAL_DEFAULT = 20000; // 自动刷新默认间隔（毫秒）
    const STORAGE_KEY = 'lofter_last_image_post';
    const REFRESH_KEY = 'lofter_auto_refresh_enabled';
    const REFRESH_INTERVAL_KEY = 'lofter_refresh_interval_ms';
    const IMAGE_HISTORY_KEY = 'lofter_image_history';
    const INITIAL_SCANNED_KEY = 'lofter_initial_scanned'; // 初始扫描标志（持久化）
    const FIRST_CHECK_KEY = 'lofter_first_check'; // 首次检查标志（持久化）
    const HISTORY_HOURS = 24; // 保留过去24小时的记录（避免跨越午夜导致记录丢失）
    const HISTORY_MAX_COUNT = 10; // 最多保留10条记录
    const BLACKLIST_URLS = [
        'https://ezaicn.lofter.com/post/1cc024b8_2b3e06d32'  // 已知的404链接
    ]; // URL黑名单，直接跳过这些链接
    
    let lastCheckedPostId = GM_getValue(STORAGE_KEY, '');
    let audioContext = null;
    let isFirstCheck = GM_getValue(FIRST_CHECK_KEY, true); // 持久化存储，避免每次刷新都重置
    let hasInitialScanned = GM_getValue(INITIAL_SCANNED_KEY, false); // 持久化存储，防止页面刷新后重复扫描
    let panelCreated = false;
    let lastRefreshAt = Date.now();
    let autoRefreshEnabled = GM_getValue(REFRESH_KEY, true);
    let refreshInterval = GM_getValue(REFRESH_INTERVAL_KEY, REFRESH_INTERVAL_DEFAULT);
    let alertPending = false;
    let latestPostUrl = '';
    let lastLoggedPostId = ''; // 跟踪上次输出日志的帖子，避免重复日志

    console.log('[图片检测器] 脚本已加载');
    if (lastCheckedPostId) {
        console.log(`[图片检测器] 📋 读取上次检测的帖子: ${lastCheckedPostId}`);
    } else {
        console.log('[图片检测器] 📋 这是首次运行，没有历史记录');
    }
    if (hasInitialScanned) {
        console.log('[图片检测器] ✓ 初始扫描已完成（从持久化存储读取）');
    }
    if (!isFirstCheck) {
        console.log('[图片检测器] ✓ 已从首次检查状态解除（从持久化存储读取）');
    }

    // 图片历史管理
    function addToImageHistory(url, postId) {
        try {
            const now = Date.now();
            let history = [];
            const stored = localStorage.getItem(IMAGE_HISTORY_KEY);
            if (stored) {
                try {
                    history = JSON.parse(stored);
                    if (!Array.isArray(history)) history = [];
                } catch {
                    history = [];
                }
            }
            
            // 先清理超过1小时的旧记录
            const oneHourAgo = now - HISTORY_HOURS * 60 * 60 * 1000;
            history = history.filter(item => item.timestamp >= oneHourAgo);
            
            // 检查是否已经存在相同URL的记录（仅检查1小时内的记录）
            if (history.some(item => item.url === url)) {
                console.log(`[图片检测器] 跳过重复记录: ${url}`);
                return;
            }
            
            // 添加新记录
            history.unshift({ url, postId, timestamp: now });
            // 限制最大数量（1小时过滤已在前面完成）
            if (history.length > HISTORY_MAX_COUNT) {
                history = history.slice(0, HISTORY_MAX_COUNT);
            }
            // 确保按时间戳降序排列（最新的在最前）
            history.sort((a, b) => b.timestamp - a.timestamp);
            localStorage.setItem(IMAGE_HISTORY_KEY, JSON.stringify(history));
            console.log(`[图片检测器] 记录图片: ${url}`);
            
            // 更新面板显示（显示历史记录中最新的含图片帖）
            updatePanelFromHistory();
        } catch (err) {
            console.error('[图片检测器] 保存历史失败:', err);
        }
    }

    function getRecentImages() {
        try {
            const stored = localStorage.getItem(IMAGE_HISTORY_KEY);
            if (!stored) return [];
            const history = JSON.parse(stored);
            if (!Array.isArray(history)) return [];
            const now = Date.now();
            const oneHourAgo = now - HISTORY_HOURS * 60 * 60 * 1000;
            // 过滤1小时内的记录，并按时间戳降序排列（最新的在最前）
            return history
                .filter(item => item.timestamp >= oneHourAgo)
                .sort((a, b) => b.timestamp - a.timestamp);
        } catch {
            return [];
        }
    }

    function clearImageHistory() {
        localStorage.removeItem(IMAGE_HISTORY_KEY);
        console.log('[图片检测器] 已清空历史记录');
    }

    // 初始化音频上下文
    function initAudio() {
        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
    }

    // 播放提示音（使用 Web Audio API 生成简单的提示音，持续3秒）
    function playNotificationSound() {
        initAudio();
        const startTime = audioContext.currentTime;
        const duration = 3; // 3秒钟
        
        // 在3秒内，每0.5秒播放一次双频提示音
        for (let i = 0; i < 6; i++) {
            const time = startTime + (i * 0.5);
            
            // 第一个频率（800Hz）
            const osc1 = audioContext.createOscillator();
            const gain1 = audioContext.createGain();
            osc1.connect(gain1);
            gain1.connect(audioContext.destination);
            osc1.frequency.value = 800;
            osc1.type = 'sine';
            gain1.gain.setValueAtTime(0.15, time);
            gain1.gain.exponentialRampToValueAtTime(0.01, time + 0.25);
            osc1.start(time);
            osc1.stop(time + 0.25);
            
            // 第二个频率（1000Hz）
            setTimeout(() => {
                if (audioContext.state === 'running') {
                    const osc2 = audioContext.createOscillator();
                    const gain2 = audioContext.createGain();
                    osc2.connect(gain2);
                    gain2.connect(audioContext.destination);
                    osc2.frequency.value = 1000;
                    osc2.type = 'sine';
                    const adjustedTime = audioContext.currentTime;
                    gain2.gain.setValueAtTime(0.15, adjustedTime);
                    gain2.gain.exponentialRampToValueAtTime(0.01, adjustedTime + 0.15);
                    osc2.start(adjustedTime);
                    osc2.stop(adjustedTime + 0.15);
                }
            }, 100 + (i * 500));
        }
    }

    // 获取帖子的唯一标识（使用 blogId 和 postId 组合）
    function getPostId(postElement) {
        const idsFromLink = getIdsFromLink(postElement);
        if (idsFromLink.blogId && idsFromLink.postId) {
            return `${idsFromLink.blogId}_${idsFromLink.postId}`;
        }

        const idsFromData = getIdsFromData(postElement);
        if (idsFromData.blogId && idsFromData.postId) {
            return `${idsFromData.blogId}_${idsFromData.postId}`;
        }

        if (!idsFromLink.blogId && !idsFromData.blogId) {
            console.log('[图片检测器] 未找到 blogId');
        }

        return null;
    }

    function getIdsFromLink(postElement) {
        const linkElement = postElement.querySelector('a[href*="/post/"]');
        if (!linkElement) return { blogId: null, postId: null };

        const href = linkElement.getAttribute('href') || '';
        const match = href.match(/\/post\/([^/?#]+)/);
        if (!match) return { blogId: null, postId: null };

        const idPart = match[1];
        if (idPart.includes('_')) {
            const [blogId, postId] = idPart.split('_');
            return { blogId, postId };
        }

        return { blogId: null, postId: idPart };
    }

    function getIdsFromData(postElement) {
        const blogId = findAttrInTree(postElement, ['data-blog-id', 'data-blogid']);
        const postId = findAttrInTree(postElement, ['data-post-id', 'data-postid', 'data-id']);
        return { blogId, postId };
    }

    function findAttrInTree(root, names) {
        for (const name of names) {
            const direct = root.getAttribute(name);
            if (direct) return direct;
        }
        for (const name of names) {
            const el = root.querySelector(`[${name}]`);
            if (el) {
                const value = el.getAttribute(name);
                if (value) return value;
            }
        }
        return null;
    }

    // 检查帖子是否包含图片
    function hasImage(postElement) {
        // 检查 .img 容器（普通图片）
        const imgDiv = postElement.querySelector('.img');
        if (imgDiv) {
            // 检查图片元素是否可见（不是 display: none）
            const style = window.getComputedStyle(imgDiv);
            if (style.display !== 'none') {
                // 检查是否有 width 样式（根据提供的 HTML 结构）
                const styleAttr = imgDiv.getAttribute('style') || '';
                if (styleAttr.includes('width')) {
                    return true;
                }
            }
        }
        
        // 检查 .imgc 容器（漫画图片）
        const imgcDiv = postElement.querySelector('.imgc');
        if (imgcDiv) {
            // 检查是否可见
            const style = window.getComputedStyle(imgcDiv);
            if (style.display !== 'none') {
                // 检查是否有 height 样式
                const styleAttr = imgcDiv.getAttribute('style') || '';
                if (styleAttr.includes('height')) {
                    return true;
                }
            }
        }
        
        return false;
    }

    // 检查帖子是否有效（基于URL黑名单）
    function isPostValid(postElement) {
        // 检查URL是否在黑名单中
        const url = getPostUrl(postElement);
        if (BLACKLIST_URLS.includes(url)) {
            return false;
        }
        
        // 基本检查：确保帖子有内容容器
        const cntDiv = postElement.querySelector('.m-icnt .cnt');
        if (!cntDiv) return false;
        
        return true;
    }

    // 检查最新内容
    function checkLatestPost() {
        const mainDiv = document.getElementById('main');
        if (alertPending) return;
        if (!mainDiv) {
            console.log('[图片检测器] 未找到 main 容器');
            return;
        }

        // 查找所有帖子容器
        const posts = Array.from(mainDiv.querySelectorAll('.m-mlist'));
        const contentPosts = posts.filter((post) => {
            if (post.id === 'tagpageheader') return false;
            return !!post.querySelector('.m-icnt .cnt');
        });
        if (contentPosts.length === 0) {
            return;
        }

        // 选择"最新"的帖子
        const latestPost = getLatestPost(contentPosts);
        if (!latestPost) {
            return;
        }

        const postUrl = getPostUrl(latestPost);
        const postId = getPostKey(latestPost);
        if (!postId) {
            return;
        }

        // 如果不是首次检查且是同一个帖子，直接返回（避免重复日志）
        if (!isFirstCheck && postId === lastLoggedPostId) {
            return;
        }

        // 检查是否包含图片
        const containsImage = hasImage(latestPost);
        const isNewPost = postId !== lastCheckedPostId;

        // 只在帖子改变时输出日志，避免控制台被相同日志刷屏
        if (postId !== lastLoggedPostId) {
            lastLoggedPostId = postId;
            
            console.log(`[图片检测器] 🔍 当前检测到的帖子（用于触发判断）: ${postUrl}`);
            console.log(`[图片检测器] 包含图片: ${containsImage ? 'True' : 'False'}`);
            console.log(`[图片检测器] 是新帖: ${isNewPost ? 'True' : 'False'}`);
            console.log(`[图片检测器] isFirstCheck: ${isFirstCheck}`);
            console.log(`[图片检测器] alertPending: ${alertPending}`);
            console.log(`[图片检测器] 当前postId: ${postId}`);
            console.log(`[图片检测器] 上次postId: ${lastCheckedPostId}`);

            if (containsImage) {
                console.log('[图片检测器] ✓ 已将该含图片的连接记录在面板中');
                // 立即更新面板显示，即使历史记录为空（如跨越午夜导致旧记录被清除）
                latestPostUrl = postUrl;
                updatePanelLatestUrl(postUrl);
            }
        }
        
        // 棅查最新10条帖子的条件：检测到新帖子 或 首次棆查且未完成初始扫描
        const recentImages = getRecentImages();
        const shouldScanTop10 = isNewPost || (isFirstCheck && !hasInitialScanned);
        
        if (shouldScanTop10) {
            const reason = isNewPost ? '检测到新帖子' : '首次棆查';
            console.log(`[图片检测器] 检查最新10条帖子内容 (原因: ${reason}):`);
            const recentImageUrls = new Set(recentImages.map(img => img.url));
            let foundNewImages = [];
            let firstImagePostInList = null; // 用于面板显示的第一个含图片帖子
            
            for (let i = 0; i < Math.min(10, contentPosts.length); i++) {
                const url = getPostUrl(contentPosts[i]);
                
                // 跳过不存在或已删除的帖子
                if (!isPostValid(contentPosts[i])) {
                    console.log(`  [${i}] 帖子连接: ${url} (已删除或不存在，跳过)`);
                    continue;
                }
                
                const hasImg = hasImage(contentPosts[i]);
                console.log(`  [${i}] 帖子连接: ${url}`);
                console.log(`      含图片内容: ${hasImg ? 'True' : 'False'}`);
                
                // 记录第一个含图片的帖子用于面板显示
                if (hasImg && !firstImagePostInList) {
                    firstImagePostInList = url;
                }
                
                // 如果发现新的、未记录过的含图片帖子
                if (hasImg && !recentImageUrls.has(url)) {
                    foundNewImages.push({ url, postId: getPostKey(contentPosts[i]) });
                }
            }
            
            // 检查是否有遗漏的连接
            if (foundNewImages.length > 0) {
                const msgPrefix = (isFirstCheck || recentImages.length === 0) ? '📋 初始化历史记录：找到' : '📌 发现';
                console.log(`[图片检测器] ${msgPrefix} ${foundNewImages.length} 个含图片帖子，已补充记录`);
                // 逆序添加记录：从位置靠后的（较旧）开始，位置靠前的（最新）最后添加
                // 这样时间戳顺序才能和真实帖子时间顺序一致
                for (let i = foundNewImages.length - 1; i >= 0; i--) {
                    addToImageHistory(foundNewImages[i].url, foundNewImages[i].postId);
                }
                
                // 如果面板的历史列表已展开，立即更新显示
                const panel = document.getElementById('lofter-detector-panel');
                if (panel) {
                    const historyList = panel.querySelector('#history-list');
                    if (historyList && historyList.style.display !== 'none') {
                        updateHistoryDisplay();
                    }
                }
            } else if (isFirstCheck && !hasInitialScanned) {
                console.log('[图片检测器] ℹ️ 初始扫描完成，未发现含图片的帖子');
            }
            
            // 标记已完成初始扫描（无论是否找到含图片帖子）
            if (isFirstCheck && !hasInitialScanned) {
                hasInitialScanned = true;
                GM_setValue(INITIAL_SCANNED_KEY, true);
                isFirstCheck = false;
                GM_setValue(FIRST_CHECK_KEY, false);
                console.log('[图片检测器] ✓ 初始扫描完成，已标记首次检查完成');
            }
            
            // 如果是因为新帖触发的扫描，立即保存状态，防止下次检查时重复扫描
            if (isNewPost) {
                lastCheckedPostId = postId;
                GM_setValue(STORAGE_KEY, postId);
                console.log('[图片检测器] ✓ 扫描后已保存新帖状态，防止重复扫描');
            }
        }

        // 如果是新帖子且包含图片（触发条件：时间最新的帖子 + 含图片）
        if (containsImage && isNewPost) {
            console.log(`[图片检测器] 📢 条件满足：新图片帖子 (containsImage=${containsImage}, isNewPost=${isNewPost})`);
            
            // 注意：状态已在扫描后保存，这里不需要重复保存
            
            // 无论是否第一次检查，只要是新帖子就应该触发提醒
            console.log('[图片检测器] 🎨 触发弹窗和提示...');
            playNotificationSound();
            
            // 显示桌面通知（如果支持）
            if (typeof GM_notification !== 'undefined') {
                GM_notification({
                    title: '新图片更新',
                    text: '检测到包含图片的新内容！',
                    timeout: 3000
                });
            }
            
            // 显示确认弹窗
            showAcknowledgeModal();
            alertPending = true;
            addToImageHistory(postUrl, postId);
            
            // 添加历史记录后会自动更新面板和历史显示
            // 如果历史列表展开，需要刷新列表显示
            const panel = document.getElementById('lofter-detector-panel');
            if (panel) {
                const historyList = panel.querySelector('#history-list');
                if (historyList && historyList.style.display !== 'none') {
                    updateHistoryDisplay();
                }
            }
        } else if (!isNewPost && isFirstCheck) {
            // 首次检查时，如果当前帖子就是上次记录的，检查历史记录状态
            const recentImages = getRecentImages();
            if (recentImages.length > 0) {
                console.log(`[图片检测器] ℹ️ 初始化完成（历史记录中有 ${recentImages.length} 条含图片帖子），等待新帖子...`);
            } else if (containsImage) {
                console.log('[图片检测器] ℹ️ 初始化完成（已记录的含图片帖），等待新帖...');
            } else {
                console.log('[图片检测器] ℹ️ 初始化完成（当前最新帖无图片，历史记录为空），等待新含图片帖...');
            }
            lastCheckedPostId = postId;
            GM_setValue(STORAGE_KEY, postId);
            
            // 标记首次检查已完成
            isFirstCheck = false;
            GM_setValue(FIRST_CHECK_KEY, false);
        } else if (isNewPost && !containsImage) {
            // 新帖但不含图片：状态已在扫描后保存，这里只输出日志
            console.log('[图片检测器] ℹ️ 检测到新帖但不含图片，等待下一个新帖...');
        } else {
            // 其他情况的兜底处理
            if (containsImage) {
                console.log(`[图片检测器] ⚠️ 条件未满足：containsImage=${containsImage}, isNewPost=${isNewPost}`);
            }
        }
    }

    function maybeRefreshPage() {
        if (!autoRefreshEnabled || alertPending) return;
        const now = Date.now();
        if (now - lastRefreshAt >= refreshInterval) {
            lastRefreshAt = now;
            console.log('[图片检测器] 自动刷新页面');
            location.reload();
        }
    }

    function showAcknowledgeModal() {
        if (document.getElementById('lofter-ack-modal')) return;

        const overlay = document.createElement('div');
        overlay.id = 'lofter-ack-modal';
        overlay.style.cssText = `
            position: fixed;
            inset: 0;
            background: rgba(0,0,0,0.45);
            z-index: 2147483647;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        `;

        const card = document.createElement('div');
        card.style.cssText = `
            background: #111;
            color: #fff;
            padding: 20px 24px;
            border-radius: 12px;
            box-shadow: 0 12px 36px rgba(0,0,0,0.4);
            width: min(320px, 90vw);
            text-align: center;
        `;

        card.innerHTML = `
            <div style="font-size: 18px; font-weight: 700; margin-bottom: 8px;">检测到新图片</div>
            <div style="font-size: 13px; opacity: 0.8; margin-bottom: 16px;">请点击已知晓继续监测</div>
            <button id="lofter-ack-btn" style="
                background: #2ea043;
                color: #fff;
                border: none;
                border-radius: 8px;
                padding: 8px 14px;
                cursor: pointer;
                font-size: 14px;
            ">已知晓</button>
        `;

        overlay.appendChild(card);
        document.body.appendChild(overlay);

        const btn = overlay.querySelector('#lofter-ack-btn');
        btn.addEventListener('click', () => {
            alertPending = false;
            overlay.remove();
            console.log('[图片检测器] 已确认，继续监测');
        });
    }

    function getLatestPost(posts) {
        // 返回时间最新的有效帖子（不要求含图片）
        // 跳过[0]（可能是置顶帖），从[1]开始找最新的有效帖子
        if (posts.length === 0) return null;
        
        // 如果只有1个帖子，返回它（如果有效）
        if (posts.length === 1) return isPostValid(posts[0]) ? posts[0] : null;
        
        // 从[1]开始找第一个有效的帖子（跳过置顶和黑名单）
        for (let i = 1; i < posts.length; i++) {
            if (isPostValid(posts[i])) {
                return posts[i];
            }
        }
        
        // 如果[1]之后都无效，回退到[0]
        if (isPostValid(posts[0])) {
            return posts[0];
        }
        
        return null;
    }

    function getPostKey(postElement) {
        const linkElement = postElement.querySelector('a[href*="/post/"]');
        if (linkElement) {
            const href = linkElement.getAttribute('href') || '';
            if (href) return href;
        }
        return getPostId(postElement);
    }

    function getPostUrl(postElement) {
        const linkElement = postElement.querySelector('a[href*="/post/"]');
        if (!linkElement) return '';
        return linkElement.getAttribute('href') || '';
    }

    function parsePostId(postId) {
        try {
            const normalized = String(postId).replace(/^0x/i, '');
            return BigInt('0x' + normalized);
        } catch {
            return null;
        }
    }

    function formatCountdown(ms) {
        const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
        const m = Math.floor(totalSeconds / 60);
        const s = totalSeconds % 60;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    // 创建控制面板
    function createControlPanel() {
        if (panelCreated || document.getElementById('lofter-detector-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'lofter-detector-panel';
        panel.style.cssText = `
            position: fixed;
            bottom: 10px;
            left: 10px;
            background: rgba(0,0,0,0.85);
            color: white;
            font-size: 12px;
            padding: 8px 12px;
            border-radius: 6px;
            z-index: 2147483647;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            transition: opacity 0.3s;
            outline: 1px solid rgba(255,255,255,0.35);
        `;
        
        panel.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px;">
                <div style="display: flex; align-items: center; gap: 8px; flex: 1;">
                    <span style="font-size: 16px;">👁️</span>
                    <div style="flex: 1;">
                        <div style="font-weight: bold; margin-bottom: 2px;">图片监测中</div>
                        <div style="opacity: 0.7; font-size: 11px;">
                            刷新倒计时：<span id="refresh-countdown"></span>
                        </div>
                    </div>
                </div>
                <button id="history-toggle-btn" style="
                    background: #444;
                    color: white;
                    border: none;
                    border-radius: 4px;
                    padding: 4px 8px;
                    font-size: 11px;
                    cursor: pointer;
                    white-space: nowrap;
                ">历史</button>
            </div>
            <div style="opacity: 0.8; font-size: 11px; word-break: break-all; margin-bottom: 6px;">
                最新含图片帖：<span id="latest-post-url">-</span>
            </div>
            <div id="history-list" style="
                display: none;
                border-top: 1px solid rgba(255,255,255,0.2);
                padding-top: 6px;
                margin-top: 6px;
                max-height: 150px;
                overflow-y: auto;
                font-size: 10px;
            ">
                <div style="margin-bottom: 4px; opacity: 0.7;">过去1小时内的图片：</div>
                <div id="history-items" style="display: flex; flex-direction: column; gap: 4px;">
                    <span style="opacity: 0.6;">暂无记录</span>
                </div>
            </div>
        `;
        
        const target = document.body || document.documentElement;
        if (!target) return;
        target.appendChild(panel);
        panelCreated = true;
        console.log('[图片检测器] 面板已创建');

        // 历史记录展开/折叠
        const historyToggleBtn = panel.querySelector('#history-toggle-btn');
        const historyList = panel.querySelector('#history-list');
        let historyExpanded = false;
        historyToggleBtn.addEventListener('click', () => {
            historyExpanded = !historyExpanded;
            historyList.style.display = historyExpanded ? 'block' : 'none';
            historyToggleBtn.style.background = historyExpanded ? '#2ea043' : '#444';
            if (historyExpanded) {
                updateHistoryDisplay();
            }
        });

        const countdownEl = panel.querySelector('#refresh-countdown');
        if (countdownEl) {
            const updateCountdown = () => {
                if (!autoRefreshEnabled) {
                    countdownEl.textContent = '已暂停';
                    return;
                }
                const remaining = refreshInterval - (Date.now() - lastRefreshAt);
                countdownEl.textContent = formatCountdown(remaining);
            };
            updateCountdown();
            setInterval(updateCountdown, 1000);
        }
        
        // 从历史记录中读取最新的含图片帖子并初始化显示
        updatePanelFromHistory();
        if (latestPostUrl) {
            console.log(`[图片检测器] 📌 从历史记录初始化面板显示: ${latestPostUrl}`);
        }

        // 3秒后半透明
        setTimeout(() => {
            panel.style.opacity = '0.6';
        }, 3000);
        
        panel.addEventListener('mouseenter', () => {
            panel.style.opacity = '1';
        });
        
        panel.addEventListener('mouseleave', () => {
            panel.style.opacity = '0.6';
        });
    }

    function updateHistoryDisplay() {
        const panel = document.getElementById('lofter-detector-panel');
        if (!panel) return;
        const itemsDiv = panel.querySelector('#history-items');
        if (!itemsDiv) return;
        
        const images = getRecentImages().slice(0, HISTORY_MAX_COUNT); // 只显示最新的10条
        if (images.length === 0) {
            itemsDiv.innerHTML = '<span style="opacity: 0.6;">暂无记录</span>';
            return;
        }
        
        itemsDiv.innerHTML = images.map((img, idx) => `
            <a href="${img.url}" target="_blank" style="
                color: #69c0ff;
                text-decoration: none;
                border-bottom: 1px solid rgba(105,192,255,0.3);
                padding-bottom: 2px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                display: block;
                max-width: 100%;
            " title="${img.url}">
                ${idx + 1}. ${img.url.split('/').slice(-2).join('/')}
            </a>
        `).join('');
    }

    function updatePanelLatestUrl(url) {
        const panel = document.getElementById('lofter-detector-panel');
        if (!panel) return;
        const el = panel.querySelector('#latest-post-url');
        if (el) el.textContent = url;
    }

    // 从历史记录更新面板显示
    function updatePanelFromHistory() {
        const recentImages = getRecentImages();
        if (recentImages.length > 0) {
            // 历史记录已按时间排序，第一个就是最新的
            const latestUrl = recentImages[0].url;
            latestPostUrl = latestUrl;
            updatePanelLatestUrl(latestUrl);
        }
    }

    // 启动检测
    function startDetection() {
        console.log('[图片检测器] 启动检测...');
        createControlPanel();
        
        // 初始检查
        setTimeout(() => {
            checkLatestPost();
        }, 2000);
        
        // 定期检测（每 CHECK_INTERVAL 毫秒检测一次）
        setInterval(() => {
            checkLatestPost();
        }, CHECK_INTERVAL);
        
        // 定期刷新
        setInterval(() => {
            maybeRefreshPage();
        }, CHECK_INTERVAL);
    }

    // 等待页面加载完成后启动
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startDetection);
    } else {
        startDetection();
    }

    GM_registerMenuCommand('显示检测面板', () => {
        createControlPanel();
        console.log('[图片检测器] 手动创建面板');
    });

    GM_registerMenuCommand('切换自动刷新', () => {
        autoRefreshEnabled = !autoRefreshEnabled;
        GM_setValue(REFRESH_KEY, autoRefreshEnabled);
        console.log(`[图片检测器] 自动刷新: ${autoRefreshEnabled ? '开启' : '关闭'}`);
    });

    GM_registerMenuCommand('设置刷新间隔(秒)', () => {
        const currentSeconds = Math.max(1, Math.round(refreshInterval / 1000));
        const input = prompt('请输入刷新间隔(秒，>=5)：', String(currentSeconds));
        const seconds = Number.parseInt(String(input), 10);
        if (!Number.isFinite(seconds) || seconds < 5) {
            alert('刷新间隔无效，必须为数字且 >= 5 秒');
            return;
        }
        refreshInterval = seconds * 1000;
        GM_setValue(REFRESH_INTERVAL_KEY, refreshInterval);
        lastRefreshAt = Date.now();
        console.log(`[图片检测器] 刷新间隔已更新为 ${seconds} 秒`);
    });

    GM_registerMenuCommand('清空历史记录', () => {
        if (confirm('确定要清空过去1小时的图片历史记录吗？')) {
            clearImageHistory();
            hasInitialScanned = false;
            isFirstCheck = true; // 清空历史后需要重新进行首次检查
            GM_setValue(INITIAL_SCANNED_KEY, false);
            GM_setValue(FIRST_CHECK_KEY, true);
            const panel = document.getElementById('lofter-detector-panel');
            if (panel) {
                updateHistoryDisplay();
                updatePanelFromHistory(); // 更新面板显示
            }
            alert('历史记录已清空\n刷新页面后会重新扫描最新10条帖子');
        }
    });

    GM_registerMenuCommand('重置检测状态', () => {
        if (confirm('确定要重置脚本状态吗？\n这将清空记录状态，下次任何新帖出现都会判断是否需要提示')) {
            // 清空lastCheckedPostId，使得下次任何帖子都被识别为"新帖"
            // 这样如果当前最新帖含图片，就会立即触发提示
            lastCheckedPostId = '';
            GM_setValue(STORAGE_KEY, '');
            console.log('[图片检测器] 检测状态已重置，lastCheckedPostId已清空');
            
            isFirstCheck = true;
            hasInitialScanned = false;
            GM_setValue(INITIAL_SCANNED_KEY, false); // 重置持久化存储
            GM_setValue(FIRST_CHECK_KEY, true);
            lastLoggedPostId = '';
            alertPending = false;
            
            alert('检测状态已重置！\n下次出现任何新帖或当前最新帖含图片时会触发提示。');
        }
    });

    GM_registerMenuCommand('🧪 测试弹窗和声音', () => {
        console.log('[图片检测器] 开始测试...');
        
        // 播放提示音
        playNotificationSound();
        
        // 显示系统通知（可在后台显示）
        if (typeof GM_notification !== 'undefined') {
            GM_notification({
                title: '【测试】新图片更新',
                text: '这是系统级通知，即使浏览器在后台也能看到！',
                timeout: 5000
            });
        }
        
        // 显示弹窗
        setTimeout(() => {
            showAcknowledgeModal();
            alertPending = true;
            console.log('[图片检测器] 测试完成：');
            console.log('  ✓ 提示音（后台可能可以听到）');
            console.log('  ✓ 系统通知（后台也能看到）');
            console.log('  ✓ 页面弹窗（需要手动确认）');
        }, 1000);
    });

    // 兜底：等待 body 可用后再次创建
    if (!document.body) {
        const bodyObserver = new MutationObserver(() => {
            if (document.body) {
                createControlPanel();
                bodyObserver.disconnect();
            }
        });
        bodyObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

})();
