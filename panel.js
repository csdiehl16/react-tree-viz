// panel.js — data loading, tree accumulation, and orchestration

// ─── Page-side extraction ─────────────────────────────────────────────────────
// Serialized and run inside the inspected page via chrome.scripting.executeScript.
// Must be fully self-contained — no references to anything outside this function.
//

function extractReactTree() {
  const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (!hook) return { error: "React DevTools hook not found." };
  if (!hook.renderers || hook.renderers.size === 0)
    return { error: "No React renderers found." };

  /**
   * Efficiently finds the largest React Fiber tree (the "main app")
   * across all renderers and roots.
   */
  function findMainAppFiber(hook) {
    let mainRoot = null;
    let maxNodeCount = -1;

    // 1. Iterate through every renderer (e.g., react-dom, react-three-fiber)
    hook.renderers.forEach((renderer, id) => {
      const roots = hook.getFiberRoots(id);

      // 2. Iterate through every root managed by that renderer
      roots.forEach((root) => {
        const rootFiber = root.current;
        const count = countNodes(rootFiber);

        if (count > maxNodeCount) {
          console.log("new max root from: ", renderer);
          maxNodeCount = count;
          mainRoot = rootFiber;
        }
      });
    });

    return mainRoot;
  }

  /**
   * Iterative node counter to prevent stack overflow on huge trees
   */
  function countNodes(root) {
    let count = 0;
    let node = root;
    const stack = [node];

    while (stack.length > 0) {
      const current = stack.pop();
      count++;

      // Add sibling and child to stack to traverse the whole tree
      if (current.sibling) stack.push(current.sibling);
      if (current.child) stack.push(current.child);
    }
    return count;
  }

  // tag 0: FunctionComponent, 1: ClassComponent, 11: ForwardRef, 14/15: Memo/SimpleMemo
  const FUNC_TAGS = new Set([0, 1, 14, 15]);

  const INTERNAL_PATTERNS = [
    "Boundary",
    "Router",
    "__next",
    "SegmentView",
    "SegmentTrie",
    "BailoutToCSR",
    "LoadableComponent",
  ];
  function isInternal(name) {
    return INTERNAL_PATTERNS.some((p) => name.includes(p));
  }

  function getName(fiber) {
    const { tag, type } = fiber;
    if (tag === 4) return "Portal";
    if (tag === 13) return "Suspense";
    if (tag === 11) {
      const fn = type?.render || type;
      return fn?.displayName || fn?.name || type?.displayName || "ForwardRef";
    }
    if (tag === 14 || tag === 15) {
      const inner = type?.type || type;
      return inner?.displayName || inner?.name || "Memo";
    }
    if (tag === 16) return "Lazy";
    if (typeof type === "function")
      return type.displayName || type.name || "Anonymous";
    if (type != null) {
      const inner = type.type || type.render || type;
      return (
        (typeof inner === "function"
          ? inner.displayName || inner.name
          : null) ||
        type.displayName ||
        type.name ||
        null
      );
    }
    return null;
  }

  function getProps(fiber) {
    const p = fiber.memoizedProps;
    if (!p) return [];
    return Object.keys(p)
      .filter((k) => k !== "children" && k !== "ref")
      .map((k) => {
        const v = p[k];
        const t = typeof v;
        if (t === "function") return `${k}()`;
        if (t === "boolean") return v ? k : `${k}=false`;
        if (t === "number") return `${k}=${v}`;
        if (t === "string") return v.length < 16 ? `${k}="${v}"` : k;
        if (Array.isArray(v)) return `${k}=[]`;
        if (v !== null && t === "object") return `${k}={}`;
        return null;
      })
      .filter(Boolean);
  }

  function getStateNames(fiber) {
    const src = fiber?.type?.toString?.() ?? "";
    const destructured = [...src.matchAll(/\bconst\s*\[(\w+)/g)].map(
      (m) => m[1],
    );

    const hookTypes = fiber._debugHookTypes;
    if (hookTypes) {
      const names = [];
      let idx = 0;
      for (const type of hookTypes) {
        if (type === "useState" || type === "useReducer") {
          names.push(destructured[idx] ?? "state");
          idx++;
        }
      }
      return names;
    }

    // Fallback: walk memoizedState — useState/useReducer nodes have queue.dispatch
    const names = [];
    let node = fiber.memoizedState;
    let idx = 0;
    while (node) {
      if (node.queue?.dispatch) {
        names.push(destructured[idx] ?? "state");
        idx++;
      }
      node = node.next;
    }
    return names;
  }

  function findAnchoredFiber() {
    const el = document.querySelector("main") ?? document.querySelector("div#app");
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"));
    if (!key) return null;
    let f = el[key];
    while (f) {
      if (FUNC_TAGS.has(f.tag)) {
        const name = getName(f);
        if (name && !isInternal(name)) return f;
      }
      f = f.return;
    }
    return null;
  }

  const rootFiber = findAnchoredFiber() ?? findMainAppFiber(hook);

  // Iterative DFS. Each stack entry carries the fiber and the nearest user-code
  // ancestor node built so far. When a fiber passes isUserFiber it becomes a
  // node and the new anchor for its descendants; otherwise it is transparent.
  const virtual = { children: [] };
  const stack = [{ fiber: rootFiber, anchor: virtual }];

  while (stack.length) {
    const { fiber: f, anchor } = stack.pop();
    if (!f) continue;

    let next = anchor;
    if (FUNC_TAGS.has(f.tag)) {
      const name = getName(f);
      if (name && !isInternal(name)) {
        const node = {
          name,
          tag: f.tag,
          stateNames: getStateNames(f),
          props: getProps(f),
          children: [],
        };
        anchor.children.push(node);
        next = node;
      }
    }

    // Push children right-to-left so the leftmost sibling is processed first.
    const kids = [];
    let c = f.child;
    while (c) {
      kids.push(c);
      c = c.sibling;
    }
    for (let i = kids.length - 1; i >= 0; i--)
      stack.push({ fiber: kids[i], anchor: next });
  }

  if (virtual.children.length === 0)
    return { error: "No components found on this page." };
  if (virtual.children.length === 1) return virtual.children[0];
  return { name: "(multiple roots)", tag: -1, children: virtual.children };
}

// ─── Current tree ─────────────────────────────────────────────────────────────

let currentTree = null;

function countNodes(node) {
  if (!node) return 0;
  return 1 + (node.children || []).reduce((s, c) => s + countNodes(c), 0);
}

function collapseLeaves(node) {
  if (!node.children || node.children.length === 0) return node;
  node.children = node.children.map(collapseLeaves);

  const seen = new Map();
  const remove = new Set();
  node.children.forEach((child, i) => {
    if (child.children?.length) return;
    if (seen.has(child.name)) {
      const first = seen.get(child.name);
      first.count = (first.count ?? 1) + 1;
      remove.add(i);
    } else {
      seen.set(child.name, child);
    }
  });
  if (remove.size) node.children = node.children.filter((_, i) => !remove.has(i));
  return node;
}

// ─── Search ───────────────────────────────────────────────────────────────────

let searchedNode = null;

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function flattenNodes(node, ancestors = []) {
  const items = [{ name: node?.name ?? "", path: ancestors.join(" › "), node }];
  for (const child of node?.children || []) {
    items.push(...flattenNodes(child, [...ancestors, node.name]));
  }
  return items;
}

function findNodeByName(root, name) {
  if (root.name === name) return root;
  for (const child of root.children || []) {
    const found = findNodeByName(child, name);
    if (found) return found;
  }
  return null;
}

function getSuggestions(query) {
  if (!currentTree || !query.trim()) return [];
  const q = query.toLowerCase();
  return flattenNodes(currentTree)
    .filter(({ name }) => name && name.toLowerCase().includes(q))
    .slice(0, 50);
}

function closeDropdown() {
  document.getElementById("search-dropdown").classList.add("hidden");
}

function applySearchedNode(item) {
  searchedNode = item.node;
  document.getElementById("search-input").value = item.name;
  document.getElementById("search-clear").classList.add("visible");
  closeDropdown();
  renderTree(searchedNode);
}

function clearSearch() {
  searchedNode = null;
  document.getElementById("search-input").value = "";
  document.getElementById("search-clear").classList.remove("visible");
  closeDropdown();
  if (currentTree) renderTree(currentTree);
}

function renderDropdown(items) {
  const ul = document.getElementById("search-dropdown");
  ul.innerHTML = "";
  if (!items.length) {
    ul.classList.add("hidden");
    return;
  }
  items.forEach((item) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = item.name;
    li.appendChild(name);
    if (item.path) {
      const path = document.createElement("span");
      path.className = "search-path";
      path.textContent = item.path;
      li.appendChild(path);
    }
    li.addEventListener("mousedown", (e) => {
      e.preventDefault(); // keep focus on input until selection commits
      applySearchedNode(item);
    });
    ul.appendChild(li);
  });
  ul.classList.remove("hidden");
}

function initSearch() {
  const input = document.getElementById("search-input");
  const clearBtn = document.getElementById("search-clear");
  let activeIdx = -1;
  let suggestions = [];

  const handleInput = debounce(() => {
    const q = input.value;
    clearBtn.classList.toggle("visible", q.length > 0);
    suggestions = getSuggestions(q);
    activeIdx = -1;
    renderDropdown(suggestions);
  }, 200);

  input.addEventListener("input", handleInput);

  input.addEventListener("keydown", (e) => {
    const items = document
      .getElementById("search-dropdown")
      .querySelectorAll("li");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = Math.min(activeIdx + 1, items.length - 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = Math.max(activeIdx - 1, -1);
    } else if (e.key === "Enter") {
      if (activeIdx >= 0 && suggestions[activeIdx])
        applySearchedNode(suggestions[activeIdx]);
      return;
    } else if (e.key === "Escape") {
      closeDropdown();
      return;
    }
    items.forEach((li, i) => li.classList.toggle("active", i === activeIdx));
  });

  input.addEventListener("blur", () => setTimeout(closeDropdown, 150));
  clearBtn.addEventListener("click", clearSearch);
}

// ─── Orchestration ────────────────────────────────────────────────────────────

function setStatus(text, isError) {
  const el = document.getElementById("status");
  el.textContent = text;
  el.style.color = isError ? "#f85149" : "#8b949e";
}

async function loadTree() {
  setStatus("Loading…");
  document.getElementById("empty-state").classList.add("hidden");

  let result;
  try {
    const tabId = chrome.devtools.inspectedWindow.tabId;
    const [{ result: r }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractReactTree,
      world: "MAIN",
    });
    result = r;
  } catch (err) {
    setStatus(err.message || "Script injection failed", true);
    document.getElementById("empty-state").classList.remove("hidden");
    return;
  }

  if (!result || result.error) {
    setStatus(result?.error || "No data returned", true);
    document.getElementById("empty-state").classList.remove("hidden");
    return;
  }

  currentTree = collapseLeaves(result);

  if (searchedNode) {
    const updated = findNodeByName(currentTree, searchedNode.name);
    searchedNode = updated ?? null;
    if (!searchedNode) {
      document.getElementById("search-input").value = "";
      document.getElementById("search-clear").classList.remove("visible");
    }
  }

  setStatus(
    `${countNodes(currentTree)} components · click to expand · scroll to zoom`,
  );

  renderTree(searchedNode ?? currentTree);
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  initTree();
  initSearch();
  loadTree();
  document.getElementById("refresh").addEventListener("click", loadTree);
});
