/* Eisler design report: slideshow behaviour. Plain script (works from file://), no dependencies. */
(function () {
	"use strict";

	var doc = document;
	doc.documentElement.classList.add("js");

	var slides = Array.prototype.slice.call(doc.querySelectorAll(".slide"));
	if (slides.length === 0) return;

	var deck = doc.getElementById("deck");
	var overview = doc.getElementById("overview");
	var overviewGrid = doc.getElementById("overview-grid");
	var lightbox = doc.getElementById("lightbox");
	var lightboxStage = doc.getElementById("lightbox-stage");
	var progress = doc.getElementById("progress");
	var barSection = doc.getElementById("bar-section");
	var barCount = doc.getElementById("bar-count");
	var prevButton = doc.getElementById("nav-prev");
	var nextButton = doc.getElementById("nav-next");
	var current = -1;

	function element(tag, className, text) {
		var node = doc.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	}

	// ── Steps: revealed one at a time ───────────────────────────────────────────────────────

	function steps(slide) {
		return Array.prototype.slice.call(slide.querySelectorAll(".step"));
	}

	function setSteps(slide, shown) {
		steps(slide).forEach(function (step, index) {
			step.classList.toggle("pending", index >= shown);
		});
	}

	function revealNextStep(slide) {
		var pending = slide.querySelector(".step.pending");
		if (!pending) return false;
		pending.classList.remove("pending");
		return true;
	}

	function hideLastStep(slide) {
		var all = steps(slide);
		var shown = all.filter(function (step) {
			return !step.classList.contains("pending");
		});
		if (shown.length <= 1) return false;
		shown[shown.length - 1].classList.add("pending");
		return true;
	}

	// ── Navigation ──────────────────────────────────────────────────────────────────────────

	function indexOfId(id) {
		for (var i = 0; i < slides.length; i += 1) if (slides[i].getAttribute("data-id") === id) return i;
		return -1;
	}

	function hashIndex() {
		var match = /^#\/(.*)$/.exec(location.hash);
		if (!match) return -1;
		var id = match[1];
		try {
			id = decodeURIComponent(id);
		} catch (error) {
			/* keep the raw text */
		}
		return indexOfId(id);
	}

	// ── One slide per screen: a slide taller than the deck is scaled down, to a floor ───────

	var MIN_SCALE = 0.6;

	/* Below the floor the text would be too small to read; the slide then scrolls instead. */
	function fit(slide) {
		var inner = slide.querySelector(".slide-inner");
		if (!inner) return;
		inner.style.zoom = "";
		var scale = 1;
		for (var pass = 0; pass < 4 && slide.clientHeight > 0 && slide.scrollHeight > slide.clientHeight + 1 && scale > MIN_SCALE; pass += 1) {
			scale = Math.max(MIN_SCALE, (scale * slide.clientHeight) / slide.scrollHeight - 0.01);
			inner.style.zoom = String(Math.round(scale * 1000) / 1000);
		}
	}

	function fitCurrent() {
		if (current >= 0) fit(slides[current]);
	}

	function show(index, options) {
		index = Math.max(0, Math.min(slides.length - 1, index));
		var backward = index < current;
		if (index !== current) {
			if (current >= 0) slides[current].classList.remove("active", "backward");
			var slide = slides[index];
			// Arriving from the front starts with the first step; arriving from behind shows them all.
			setSteps(slide, backward ? Infinity : 1);
			slide.classList.toggle("backward", backward);
			slide.classList.add("active");
			fit(slide);
			slide.scrollTop = 0;
			current = index;
		}
		if (!options || options.hash !== false) {
			var hash = "#/" + encodeURIComponent(slides[current].getAttribute("data-id"));
			if (location.hash !== hash) {
				try {
					history.replaceState(null, "", hash);
				} catch (error) {
					location.hash = hash;
				}
			}
		}
		updateChrome();
	}

	function next() {
		if (revealNextStep(slides[current])) return;
		show(current + 1);
	}

	function previous() {
		if (hideLastStep(slides[current])) return;
		show(current - 1);
	}

	// ── Progress bar, which is also the section navigation ──────────────────────────────────

	var sections = [];
	slides.forEach(function (slide, index) {
		var name = slide.getAttribute("data-section") || "";
		var last = sections[sections.length - 1];
		if (last && last.name === name) last.count += 1;
		else sections.push({ name: name, first: index, count: 1 });
	});

	sections.forEach(function (section) {
		var button = element("button", "segment");
		button.type = "button";
		button.style.flex = section.count + " 1 0";
		button.title = section.name || "Title";
		var track = element("span", "segment-track");
		section.fill = element("span", "segment-fill");
		track.appendChild(section.fill);
		button.appendChild(track);
		button.appendChild(element("span", "segment-name", section.name));
		button.addEventListener("click", function () {
			show(section.first);
		});
		section.button = button;
		progress.appendChild(button);
	});

	function updateChrome() {
		var slide = slides[current];
		sections.forEach(function (section) {
			var done = Math.max(0, Math.min(section.count, current - section.first + 1));
			section.fill.style.width = (done / section.count) * 100 + "%";
			section.button.classList.toggle("current", current >= section.first && current < section.first + section.count);
		});
		barSection.textContent = slide.getAttribute("data-section") || "";
		barCount.textContent = current + 1 + " / " + slides.length;
		prevButton.disabled = current === 0;
		nextButton.disabled = current === slides.length - 1 && !slide.querySelector(".step.pending");
		doc.title = slide.getAttribute("data-title") + " · " + baseTitle;
	}
	var baseTitle = doc.title;

	// ── Overview grid ───────────────────────────────────────────────────────────────────────

	function buildOverview() {
		overviewGrid.textContent = "";
		sections.forEach(function (section) {
			overviewGrid.appendChild(element("h3", "overview-section", section.name || "Title"));
			var cards = element("div", "overview-cards");
			for (var i = section.first; i < section.first + section.count; i += 1) {
				(function (index) {
					var slide = slides[index];
					var card = element("button", "card" + (index === current ? " current" : ""));
					card.type = "button";
					card.appendChild(element("span", "card-number", String(index + 1)));
					card.appendChild(element("span", "card-title", slide.getAttribute("data-title")));
					card.appendChild(element("span", "card-takeaway", slide.getAttribute("data-takeaway")));
					card.addEventListener("click", function () {
						closeOverview();
						show(index);
					});
					cards.appendChild(card);
				})(i);
			}
			overviewGrid.appendChild(cards);
		});
	}

	function openOverview() {
		buildOverview();
		overview.hidden = false;
		var active = overviewGrid.querySelector(".card.current");
		if (active && active.focus) active.focus();
	}

	function closeOverview() {
		overview.hidden = true;
	}

	// ── Figures enlarge to the full screen ──────────────────────────────────────────────────

	function openLightbox(button) {
		var picture = button.querySelector("img, svg");
		if (!picture) return;
		lightboxStage.textContent = "";
		lightboxStage.appendChild(picture.cloneNode(true));
		lightbox.hidden = false;
	}

	function closeLightbox() {
		lightbox.hidden = true;
		lightboxStage.textContent = "";
	}

	// ── Before / after slider ───────────────────────────────────────────────────────────────

	Array.prototype.forEach.call(doc.querySelectorAll(".compare-range"), function (range) {
		range.addEventListener("input", function () {
			range.parentNode.style.setProperty("--split", range.value + "%");
		});
	});

	// ── Source links: the Eisler UI when served from it, plain files otherwise ───────────────

	var served = /^\/api\/projects\/([^/]+)\/files\//.exec(location.pathname);
	if (served) {
		Array.prototype.forEach.call(doc.querySelectorAll("a[data-path]"), function (link) {
			// "library:<path>" names a library file; the prefix stays readable, every segment is encoded.
			var raw = link.getAttribute("data-path");
			var prefix = raw.indexOf("library:") === 0 ? "library:" : "";
			var path = prefix + raw.slice(prefix.length).split("/").map(encodeURIComponent).join("/");
			// The exact spot (datasheet page, text, slide) travels as the Anchor JSON in the query string.
			var anchor = link.getAttribute("data-anchor");
			link.setAttribute("href", "/projects/" + served[1] + "/artifacts/" + path + (anchor ? "?anchor=" + encodeURIComponent(anchor) : ""));
			link.setAttribute("target", "_parent");
		});
	}

	// ── Input ───────────────────────────────────────────────────────────────────────────────

	doc.addEventListener("click", function (event) {
		var target = event.target;
		var zoom = target.closest ? target.closest(".zoom") : null;
		if (zoom) {
			openLightbox(zoom);
			return;
		}
		var toc = target.closest ? target.closest(".toc a") : null;
		if (toc) {
			event.preventDefault();
			show(indexOfId(decodeURIComponent(toc.getAttribute("href").slice(2))));
			return;
		}
		// Tap zones: the outer eighth of the deck on either side, wherever nothing else is clickable.
		if (!deck.contains(target) || (target.closest && target.closest("a, button, input, table, .compare-frame"))) return;
		if (window.getSelection && String(window.getSelection()) !== "") return;
		var box = deck.getBoundingClientRect();
		if (box.width === 0) return;
		var position = (event.clientX - box.left) / box.width;
		if (position > 0.875) next();
		else if (position < 0.125) previous();
	});

	prevButton.addEventListener("click", previous);
	nextButton.addEventListener("click", next);
	doc.getElementById("overview-open").addEventListener("click", openOverview);
	doc.getElementById("overview-close").addEventListener("click", closeOverview);
	lightbox.addEventListener("click", closeLightbox);

	doc.addEventListener("keydown", function (event) {
		if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
		var tag = event.target && event.target.tagName;
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
		var key = event.key;
		if (key === "Escape") {
			closeLightbox();
			closeOverview();
			return;
		}
		if (!lightbox.hidden) return;
		if (key === "o" || key === "O") {
			if (overview.hidden) openOverview();
			else closeOverview();
			event.preventDefault();
			return;
		}
		if (!overview.hidden) return;
		// Space or Enter on a focused button or link belongs to that control.
		if ((key === " " || key === "Enter") && (tag === "BUTTON" || tag === "A")) return;
		if (key === "ArrowRight" || key === "PageDown" || (key === " " && !event.shiftKey)) next();
		else if (key === "ArrowLeft" || key === "PageUp" || (key === " " && event.shiftKey)) previous();
		else if (key === "Home") show(0);
		else if (key === "End") show(slides.length - 1);
		else return;
		event.preventDefault();
	});

	var touchX = null;
	var touchY = null;
	deck.addEventListener(
		"touchstart",
		function (event) {
			if (event.target.closest && event.target.closest(".compare-frame, .table-scroll")) return;
			touchX = event.touches[0].clientX;
			touchY = event.touches[0].clientY;
		},
		{ passive: true },
	);
	deck.addEventListener(
		"touchend",
		function (event) {
			if (touchX === null) return;
			var dx = event.changedTouches[0].clientX - touchX;
			var dy = event.changedTouches[0].clientY - touchY;
			touchX = null;
			if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
			if (dx < 0) next();
			else previous();
		},
		{ passive: true },
	);

	window.addEventListener("hashchange", function () {
		var index = hashIndex();
		if (index >= 0 && index !== current) show(index, { hash: false });
	});

	window.addEventListener("beforeprint", function () {
		slides.forEach(function (slide) {
			setSteps(slide, Infinity);
			var inner = slide.querySelector(".slide-inner");
			if (inner) inner.style.zoom = "";
		});
	});
	window.addEventListener("afterprint", fitCurrent);
	window.addEventListener("resize", fitCurrent);
	// Pictures that arrive after the first layout change the slide's height.
	window.addEventListener("load", fitCurrent);

	var start = hashIndex();
	show(start >= 0 ? start : 0, { hash: start >= 0 });
})();
