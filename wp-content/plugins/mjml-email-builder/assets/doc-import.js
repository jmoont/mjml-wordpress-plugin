/* global jQuery, mjmlEb */
/**
 * Import a week's content from the BES newsletter Google Doc.
 *
 * The doc gives each week its own tab, and every tab is the same set of labelled
 * tables: "This Shabbat" times, the Croxdale/Yavneh service grids, weekday
 * services, then one single-cell table per section (Mazal Tov, Stone settings,
 * Yahrzeits…). This file turns a paste of one of those tabs into editor blocks.
 *
 * Why a contenteditable rather than a textarea: pasting a Google Docs tab as
 * plain text throws away the table structure, the bold runs and the links, and
 * runs multi-line cells together. The clipboard also carries HTML, which keeps
 * all four — so we catch the paste in a contenteditable and read that instead.
 * A plain-text paste still works; it just falls back to a line-based reading.
 */
jQuery( function ( $ ) {

	var $modal = $( '#mjml-doc-import' );
	if ( ! $modal.length ) return;

	var $paste  = $( '#mjml-doc-import-paste' );
	var $report = $( '#mjml-doc-import-report' );
	var $insert = $( '#mjml-doc-import-insert' );
	var parsed  = null;

	// ── Label matching ───────────────────────────────────────────────────────

	// Section labels in the doc carry an italic hint after them ("Mazal Tov
	// *Calendar, group and email.*"). Cut the hint, then flatten punctuation so
	// "D'var Torah" and "Dvar Torah" are the same key.
	function normLabel( text ) {
		return String( text || '' )
			.split( /\s{2,}|\*/ )[0]
			.toLowerCase()
			.replace( /[^a-z0-9 ]+/g, '' )
			.replace( /\s+/g, ' ' )
			.trim();
	}

	// The single-cell sections, keyed by their normalised label.
	var SECTIONS = {
		'special days':      { kind: 'notice', title: 'Special Days' },
		'flyers and events': { kind: 'flyers' },
		'intro':             { kind: 'byline' },
		'mazal tov':         { kind: 'notice', title: 'Mazal Tov to' },
		'long life':         { kind: 'notice', title: 'Long Life to' },
		'stone settings':    { kind: 'notice', title: 'Stone Settings' },
		'sponsorships':      { kind: 'notice', title: 'Sponsorships' },
		'dvar torah':        { kind: 'byline', heading: "D'var Torah" },
		'yahrzeits':         { kind: 'yahrzeits' },
		'simcha':            { kind: 'byline', heading: 'Simcha' },
	};

	// ── HTML cleanup ─────────────────────────────────────────────────────────

	function esc( str ) {
		return $( '<span>' ).text( str == null ? '' : String( str ) ).html();
	}

	// Google Docs marks bold and italic with styles on <span>, not with
	// <strong>/<em>, so a naive tag whitelist would drop every bit of emphasis in
	// the paste. Read the resolved style rather than the style attribute: a paste
	// carries inline styles, but the same markup saved or exported from Docs uses
	// classes instead, and getComputedStyle sees both. It only works on nodes in
	// the document, so fall back to the attribute when there's no view.
	function styleOf( el ) {
		var view = el.ownerDocument && el.ownerDocument.defaultView;
		if ( view && view.getComputedStyle && el.isConnected ) {
			try { return view.getComputedStyle( el ); } catch ( e ) {}
		}
		return null;
	}

	function isBold( el ) {
		var cs = styleOf( el );
		var weight = cs ? cs.fontWeight : ( /font-weight\s*:\s*([^;]+)/i.exec( el.getAttribute( 'style' ) || '' ) || [] )[1];
		if ( ! weight ) return false;
		weight = String( weight ).trim().toLowerCase();
		return 'bold' === weight || 'bolder' === weight || parseInt( weight, 10 ) >= 600;
	}

	function isItalic( el ) {
		var cs = styleOf( el );
		var fs = cs ? cs.fontStyle : ( /font-style\s*:\s*([^;]+)/i.exec( el.getAttribute( 'style' ) || '' ) || [] )[1];
		return 'italic' === String( fs || '' ).trim().toLowerCase();
	}

	// Fold the styles back into real tags, keep links and list structure, and
	// discard everything else.
	function sanitize( node ) {
		var out = '';
		for ( var i = 0; i < node.childNodes.length; i++ ) {
			var child = node.childNodes[ i ];

			if ( 3 === child.nodeType ) { out += esc( child.nodeValue ); continue; }
			if ( 1 !== child.nodeType ) continue;

			var tag   = child.tagName.toUpperCase();
			var inner = sanitize( child );

			if ( 'BR' === tag ) { out += '<br />'; continue; }

			if ( 'A' === tag ) {
				var href = child.getAttribute( 'href' ) || '';
				// Docs wraps external links in a redirector; unwrap to the real target.
				var via  = /[?&]q=([^&]+)/.exec( href );
				if ( via && /google\.com\/url/.test( href ) ) href = decodeURIComponent( via[1] );
				out += href ? '<a href="' + esc( href ) + '">' + inner + '</a>' : inner;
				continue;
			}

			if ( 'UL' === tag || 'OL' === tag || 'LI' === tag ) {
				out += '<' + tag.toLowerCase() + '>' + inner + '</' + tag.toLowerCase() + '>';
				continue;
			}

			if ( ! inner.trim() ) continue;

			var bold   = ( 'B' === tag || 'STRONG' === tag || isBold( child ) );
			var italic = ( 'I' === tag || 'EM' === tag || isItalic( child ) );

			if ( bold )   inner = '<strong>' + inner + '</strong>';
			if ( italic ) inner = '<em>' + inner + '</em>';
			out += inner;
		}
		return out;
	}

	// Collapse the <strong><strong>x</strong></strong> nesting that Docs' own
	// bold-inside-bold markup produces, and drop empty emphasis.
	function tidy( html ) {
		return String( html || '' )
			.replace( /&nbsp;|\u00a0/g, ' ' )
			.replace( /<(strong|em)>\s*<\/\1>/g, '' )
			.replace( /<strong>(\s*)<strong>/g, '<strong>$1' )
			.replace( /<\/strong>(\s*)<\/strong>/g, '$1</strong>' )
			// Whitespace that opens or closes an emphasis run belongs outside it.
			.replace( /<(strong|em)>(\s+)/g, '$2<$1>' )
			.replace( /(\s+)<\/(strong|em)>/g, '</$2>$1' )
			.replace( /\s+/g, ' ' )
			.trim();
	}

	// Visible length of a fragment: tags and entity whitespace don't count, so a
	// cell holding only "&nbsp;" reads as the empty cell it is.
	function plainLength( html ) {
		return String( html || '' )
			.replace( /<[^>]+>/g, '' )
			.replace( /&nbsp;|\u00a0/g, ' ' )
			.trim().length;
	}

	// ── Reading cells ────────────────────────────────────────────────────────

	// A cell's content as plain lines. Docs puts each line of a multi-line cell in
	// its own <p>, so lines survive the paste — we just have to put the breaks
	// back before flattening to text.
	function textLines( el ) {
		if ( ! el ) return [];
		var clone = el.cloneNode( true );
		$( clone ).find( 'br' ).replaceWith( '\n' );
		$( clone ).find( 'p, div, li, tr' ).each( function () {
			this.insertAdjacentText( 'afterend', '\n' );
		} );
		// Strip Docs' bullet glyphs, but never '*' — the Yahrzeit block reads
		// *text* as a day heading, so eating a leading asterisk would silently
		// un-bold every date in the list.
		return clone.textContent.split( '\n' )
			.map( function ( l ) {
				return l.replace( /^[\s•○▪●\-–—]+/, '' )
					.replace( /[\s\u00a0]+/g, ' ' )
					.trim();
			} )
			.filter( function ( l ) { return l.length > 0; } );
	}

	// The same, but each line keeps its bold/italic/links.
	function htmlLines( el ) {
		if ( ! el ) return [];
		var items = el.querySelectorAll( 'li' );
		var parts = [];

		if ( items.length ) {
			for ( var i = 0; i < items.length; i++ ) parts.push( tidy( sanitize( items[ i ] ) ) );
		} else {
			var blocks = el.querySelectorAll( 'p, div' );
			if ( blocks.length ) {
				for ( var j = 0; j < blocks.length; j++ ) {
					// Only leaf blocks, or nested ones would be counted twice.
					if ( blocks[ j ].querySelector( 'p, div' ) ) continue;
					parts.push( tidy( sanitize( blocks[ j ] ) ) );
				}
			} else {
				parts = tidy( sanitize( el ) ).split( /<br \/>/ );
			}
		}

		return parts
			.map( function ( h ) { return h.replace( /^(?:<br \/>|[\s•○▪●\-–—])+/, '' ).trim(); } )
			.filter( function ( h ) { return plainLength( h ) > 0; } );
	}

	function cellText( el ) { return textLines( el ).join( ' ' ).trim(); }

	// A section's label cell reads "Mazal Tov" followed by an italic hint about
	// what belongs in it ("Calendar, group and email."). Read the label from the
	// non-italic text: splitting the flattened string on whitespace would depend
	// on how many spaces the author happened to leave between the two.
	function labelText( el ) {
		if ( ! el ) return '';
		var out = '';
		( function walk( node ) {
			for ( var i = 0; i < node.childNodes.length; i++ ) {
				var c = node.childNodes[ i ];
				if ( 3 === c.nodeType ) { out += c.nodeValue; continue; }
				if ( 1 !== c.nodeType ) continue;
				var tag = c.tagName.toUpperCase();
				if ( 'I' === tag || 'EM' === tag || isItalic( c ) ) continue;
				walk( c );
			}
		} )( el );
		return out.replace( /[\s\u00a0]+/g, ' ' ).trim();
	}

	// ── Times ────────────────────────────────────────────────────────────────

	var TIME_RE = /\b(\d{1,2}[.:]\d{2}\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))/i;

	// Service lines come in both orders — "4.10 - Minchah and Ma'ariv" and
	// "Hashkama at 8am" — so look at which side of the time the words are on.
	function splitTime( line ) {
		var m = TIME_RE.exec( line );
		if ( ! m ) return { label: line, time: '' };

		var time   = m[1].trim();
		var before = line.slice( 0, m.index ).trim();
		var after  = line.slice( m.index + m[0].length ).trim();

		if ( ! before ) {
			return { label: after.replace( /^[-–—:,]\s*/, '' ).trim(), time: time };
		}
		return {
			label: before.replace( /\s+(?:at|from)$/i, '' ).replace( /[,:\-]$/, '' ).trim(),
			time:  after ? time + ' ' + after : time,
		};
	}

	// ── Table classification ─────────────────────────────────────────────────

	function rowsOf( table ) {
		var rows = [];
		$( table ).find( 'tr' ).each( function () {
			var cells = [];
			$( this ).children( 'td, th' ).each( function () { cells.push( this ); } );
			if ( cells.length ) rows.push( cells );
		} );
		return rows;
	}

	function looksBlank( el ) { return ! plainLength( cellText( el ) ); }

	// ── Section parsers ──────────────────────────────────────────────────────

	// Doc label → the Shabbat Times block's own field or time row. The display
	// order here is the order the rows come out in, not the doc's grid order.
	var TIME_ROWS = [
		{ key: 'latest shema',       label: 'Latest Shema',             detail: '',               bold: false },
		{ key: 'earliest mincha',    label: 'Earliest Mincha',          detail: '',               bold: false },
		{ key: 'plag',               label: 'Earliest Lighting',        detail: 'Plag HaMincha',  bold: false },
		{ key: 'community lighting', label: 'Community Candle Lighting', detail: '',              bold: true  },
		{ key: 'shabbat begins',     label: 'Shabbat Begins',           detail: '',               bold: true  },
		{ key: 'shabbat ends',       label: 'Shabbat Ends',             detail: '',               bold: true  },
	];

	function parseShabbat( rows, report ) {
		// The grid is label/value pairs laid out two pairs to a row.
		var values = {};
		rows.forEach( function ( cells ) {
			for ( var i = 0; i + 1 < cells.length; i += 2 ) {
				var key = normLabel( cellText( cells[ i ] ) );
				var val = cellText( cells[ i + 1 ] );
				if ( key && val ) values[ key ] = val;
			}
		} );

		var times = [];
		TIME_ROWS.forEach( function ( row ) {
			if ( ! values[ row.key ] ) return;
			times.push( { label: row.label, detail: row.detail, time: values[ row.key ], notes: '', bold: row.bold } );
		} );

		if ( ! values['parsha'] && ! times.length ) return null;

		report.push( 'Shabbat Times — ' + ( values['parsha'] || 'no parsha' ) + ', ' + times.length + ' times' );

		return {
			type: 'shabbat_times',
			parsha:      values['parsha'] || '',
			subtitle:    values['special week'] || '',
			dates:       values['shabbat date'] || '',
			hebrew_date: values['hebrew date'] || '',
			times:       times,
		};
	}

	// The services grid alternates a row of two column headings ("Croxdale -
	// Friday night" / "Yavneh - Friday night") with a row of their two cells.
	function parseServiceGrid( rows, report ) {
		var out = [];

		for ( var i = 0; i + 1 < rows.length; i += 2 ) {
			var heads = rows[ i ], bodies = rows[ i + 1 ];
			if ( heads.length < 2 || bodies.length < 2 ) continue;
			if ( looksBlank( bodies[0] ) && looksBlank( bodies[1] ) ) continue;

			var leftHead  = cellText( heads[0] );
			var rightHead = cellText( heads[1] );
			// "Croxdale - Friday night" → shul name for the column, session for the
			// block title. Both columns name the same session.
			var leftName  = leftHead.split( /\s[-–]\s/ )[0].trim();
			var rightName = rightHead.split( /\s[-–]\s/ )[0].trim();
			var session   = ( leftHead.split( /\s[-–]\s/ )[1] || rightHead.split( /\s[-–]\s/ )[1] || '' ).trim();

			// A session, not a finished block. Merge mode has to match these columns
			// and their lines against whatever shape the email already uses — the
			// live email keeps Friday night as a single Service List and Shabbat as
			// a two-column one — so the parse stops at this shared intermediate and
			// blockFromSession() builds a block from it only for append and replace.
			var sess = {
				session: session ? session.replace( /^./, function ( c ) { return c.toUpperCase(); } ) : '',
				columns: [ columnFrom( leftName, bodies[0] ), columnFrom( rightName, bodies[1] ) ],
			};
			out.push( sess );

			report.push( 'Services — ' + ( sess.session || leftHead ) + ' (' +
				sess.columns[0].items.length + ' / ' + sess.columns[1].items.length + ' items)' );
		}

		return out;
	}

	function columnFrom( name, cell ) {
		var color = /croxdale/i.test( name ) ? 'croxdale' : ( /yavneh/i.test( name ) ? 'yavneh' : '' );
		var items = textLines( cell ).map( function ( line ) {
			var t = splitTime( line );
			return { label: t.label, color: '', time: t.time, notes: '' };
		} );

		// A column holding nothing but a time ("4.10pm") is itself the service:
		// Friday night is one time per shul, so the name sits in the heading and
		// the cell carries only the time. Without this the item would keep a blank
		// label and match nothing on the way in.
		if ( 1 === items.length && ! items[0].label ) items[0].label = name;

		return { title: name, title_color: color, items: items };
	}

	// The two-column block that append and replace insert for a session.
	function blockFromSession( sess ) {
		return {
			type:  'service_list_two',
			title: sess.session,
			intro: '',
			left:  sess.columns[0],
			right: sess.columns[1],
		};
	}

	// Weekday services arrive as Service / Days / Time rows, with the same service
	// repeated for each set of days. The block models that as a sub-heading per
	// service and one item per days+time, which is how these lists are written by
	// hand — so group by service name. That reorders rows the doc interleaved.
	function parseWeekday( rows, report ) {
		var order = [], byService = {}, seen = {}, dupes = 0;

		rows.forEach( function ( cells ) {
			if ( cells.length < 3 ) return;
			var service = cellText( cells[0] );
			var days    = cellText( cells[1] );
			var time    = cellText( cells[2] );

			if ( ! service || ! time ) return;
			if ( 'service' === normLabel( service ) ) return; // header row

			var fingerprint = [ service, days, time ].join( '|' ).toLowerCase();
			if ( seen[ fingerprint ] ) { dupes++; return; }
			seen[ fingerprint ] = true;

			if ( ! byService[ service ] ) { byService[ service ] = []; order.push( service ); }
			byService[ service ].push( { label: days, color: '', time: time, notes: '' } );
		} );

		if ( ! order.length ) return null;

		var items = [];
		order.forEach( function ( service ) {
			items.push( { kind: 'sub', label: service, color: '' } );
			byService[ service ].forEach( function ( it ) { items.push( it ); } );
		} );

		report.push( 'Weekday services — ' + order.length + ' services, ' +
			( items.length - order.length ) + ' times' +
			( dupes ? ' · ' + dupes + ' duplicate row' + ( 1 === dupes ? '' : 's' ) + ' dropped' : '' ) );

		// One block for append/replace, plus the same data as a column per service
		// for merge: the live email models weekday services as two columns headed
		// by service name with the days as items, where this block uses one column
		// with a sub-heading per service. Same rows, different shape.
		return {
			block: { type: 'service_list', title: 'Weekday Services', intro: '', footnote: '', items: items },
			columns: order.map( function ( service ) {
				return { title: service, title_color: '', items: byService[ service ] };
			} ),
		};
	}

	// ── Assembly ─────────────────────────────────────────────────────────────

	function sectionHeader( title ) {
		return {
			type: 'section_header',
			title: title,
			anchor_id: title.toLowerCase().replace( /[^a-z0-9]+/g, '-' ).replace( /^-|-$/g, '' ),
			include_in_nav: true,
			padding_top: '20px',
			padding_bottom: '20px',
		};
	}

	function plainText( html ) {
		return $( '<div>' ).html( String( html || '' ) ).text().trim();
	}

	// The byline sections — Intro and D'var Torah — name their writer on the first
	// line. The rota usually fills in only that name by Monday and the piece lands
	// later, so lead with the name in bold and leave an empty paragraph to write
	// the body into.
	function bylineHtml( lines ) {
		if ( ! lines || ! lines.length ) return '<p></p>';
		return '<p>' + emphasise( lines[0] ) + '</p>' +
			lines.slice( 1 ).map( function ( l ) { return '<p>' + l + '</p>'; } ).join( '' ) +
			( lines.length > 1 ? '' : '<p></p>' );
	}

	// Bold a line, unless it is already bold end to end. The doc usually marks
	// the writer's name bold itself and sanitize() keeps that, so wrapping
	// unconditionally produced <strong><strong>Name</strong></strong>.
	function emphasise( line ) {
		var probe = $( '<div>' ).html( String( line || '' ) );
		var kids  = probe.children();
		if ( 1 === kids.length && 'STRONG' === kids[0].tagName &&
			probe.text().trim() === $( kids[0] ).text().trim() ) {
			return line;
		}
		return '<strong>' + line + '</strong>';
	}

	function parasHtml( lines ) {
		if ( ! lines || ! lines.length ) return '<p></p>';
		return lines.map( function ( l ) { return '<p>' + l + '</p>'; } ).join( '' );
	}

	function listHtml( lines ) {
		if ( ! lines || ! lines.length ) return '<ul><li></li></ul>';
		return '<ul>' + lines.map( function ( l ) { return '<li>' + l + '</li>'; } ).join( '' ) + '</ul>';
	}

	function noticeBlock( title, lines ) {
		return {
			type: 'notice_list',
			title: title,
			content: listHtml( lines ),
		};
	}

	function parse( root ) {
		var report  = [];
		var skipped = [];
		var found   = {};
		var services = [];

		var tables = root.querySelectorAll( 'table' );

		if ( ! tables.length ) {
			return { blocks: [], sections: {}, flyers: [], noRole: [], report: [], skipped: [],
				error: 'No tables found in the paste. Select the whole tab in the doc — from "This Shabbat" down to the last box — and paste again.' };
		}

		for ( var t = 0; t < tables.length; t++ ) {
			// Docs nests a wrapper table around each one; only read the innermost.
			if ( tables[ t ].querySelector( 'table' ) ) continue;

			var rows = rowsOf( tables[ t ] );
			if ( ! rows.length ) continue;

			var width    = rows[0].length;
			var label    = labelText( rows[0][0] );
			var firstCol = normLabel( label );

			// 4-wide label/value grid → Shabbat times.
			if ( width >= 4 ) {
				var st = parseShabbat( rows, report );
				if ( st ) found.shabbat = st;
				continue;
			}

			// 3-wide Service/Days/Time grid → weekday services.
			if ( 3 === width ) {
				var wk = parseWeekday( rows, report );
				if ( wk ) found.weekday = wk;
				continue;
			}

			// 2-wide → the Croxdale/Yavneh grid.
			if ( 2 === width ) {
				services = services.concat( parseServiceGrid( rows, report ) );
				continue;
			}

			// 1-wide → a labelled section, label in the first row.
			var def = SECTIONS[ firstCol ];
			var body = rows.length > 1 ? rows[ 1 ][ 0 ] : null;

			if ( ! def ) {
				if ( firstCol ) skipped.push( '"' + label + '" — not a section I recognise' );
				continue;
			}
			if ( ! body || looksBlank( body ) ) {
				skipped.push( label + ' — empty' );
				continue;
			}

			found[ firstCol ] = { def: def, body: body };
		}

		// ── What the week says, keyed by import role ─────────────────────────
		// Built once and used twice: merge mode hands these to the blocks the email
		// already has, and append/replace turn them into new blocks below. One
		// source for both means the two modes can never disagree about the week.
		var sections = {};
		var noRole   = []; // parsed content that has no role to carry it

		if ( found['intro'] ) {
			sections.welcome = { kind: 'byline', lines: htmlLines( found['intro'].body ) };
			report.push( 'Intro — by ' + plainText( sections.welcome.lines[0] ) );
		}

		if ( found.shabbat ) {
			sections.shabbat_times = { kind: 'times', times: found.shabbat };
		}

		// "Friday night" and "Shabbat" are the two sessions the doc always carries;
		// anything else in that grid has no block waiting for it.
		var SESSION_ROLES = [
			{ re: /friday/i,            role: 'friday_night' },
			{ re: /shabbat|saturday/i,  role: 'shabbat_services' },
		];
		services.forEach( function ( sess ) {
			var hit = SESSION_ROLES.filter( function ( s ) { return s.re.test( sess.session ); } )[0];
			if ( hit && ! sections[ hit.role ] ) {
				sections[ hit.role ] = { kind: 'services', session: sess.session, columns: sess.columns };
			} else {
				noRole.push( 'Services “' + ( sess.session || 'unnamed' ) + '”' );
			}
		} );

		if ( found.weekday ) {
			sections.weekday_services = { kind: 'services', session: 'Weekday', columns: found.weekday.columns };
		}

		// The single-cell boxes. Notices become a <ul>; the byline sections lead
		// with the writer's name in bold; Simcha is plain paragraphs.
		var BOX_ROLES = [
			{ key: 'special days',   role: 'special_days',   kind: 'list',   name: 'Special Days'   },
			{ key: 'mazal tov',      role: 'mazal_tov',      kind: 'list',   name: 'Mazal Tov'      },
			{ key: 'long life',      role: 'long_life',      kind: 'list',   name: 'Long life'      },
			{ key: 'stone settings', role: 'stone_settings', kind: 'list',   name: 'Stone settings' },
			{ key: 'sponsorships',   role: 'sponsorships',   kind: 'list',   name: 'Sponsorships'   },
			{ key: 'simcha',         role: 'simcha',         kind: 'paras',  name: 'Simcha'         },
			{ key: 'dvar torah',     role: 'dvar_torah',     kind: 'byline', name: "D'var Torah"    },
		];
		BOX_ROLES.forEach( function ( def ) {
			if ( ! found[ def.key ] ) return;
			var lines = htmlLines( found[ def.key ].body );
			if ( ! lines.length ) return;
			sections[ def.role ] = { kind: def.kind, lines: lines };
			report.push( def.name + ' — ' + lines.length + ' line' + ( 1 === lines.length ? '' : 's' ) );
		} );

		if ( found['yahrzeits'] ) {
			// The doc already writes the day headings as *Shabbat 7 November*, which
			// is the asterisk-for-bold the Yahrzeit block itself understands — so the
			// lines go across untouched.
			var yLines = textLines( found['yahrzeits'].body );
			sections.yahrzeits = { kind: 'yahrzeits', text: yLines.join( '\n' ) };
			report.push( 'Yahrzeits — ' +
				yLines.filter( function ( l ) { return ! /^\*.*\*$/.test( l ); } ).length + ' names' );
		}

		// Flyers carry no artwork in the doc, so there is nothing to merge: the
		// names are a checklist of what still has to be uploaded by hand.
		var flyers = found['flyers and events'] ? textLines( found['flyers and events'].body ) : [];
		if ( flyers.length ) report.push( 'Flyers — ' + flyers.length + ' to add by hand' );

		// ── Build the email in a fixed order, whatever order the doc was in ──
		var blocks = [];

		blocks.push( { type: 'navbar', label: 'Also in this email:', padding_top: '10px', padding_bottom: '10px' } );

		if ( sections.welcome ) {
			blocks.push( { type: 'text', css_class: 'welcome', content: bylineHtml( sections.welcome.lines ) } );
		}

		if ( found.shabbat || services.length || found.weekday || found['special days'] ) {
			blocks.push( sectionHeader( 'This Shabbat' ) );
		}
		if ( found.shabbat ) blocks.push( found.shabbat );
		services.forEach( function ( sess ) { blocks.push( blockFromSession( sess ) ); } );
		if ( found.weekday ) blocks.push( found.weekday.block );
		if ( sections.special_days ) {
			blocks.push( noticeBlock( 'Special Days', sections.special_days.lines ) );
		}

		var community = [
			{ role: 'mazal_tov',      title: 'Mazal Tov to'   },
			{ role: 'long_life',      title: 'Long Life to'   },
			{ role: 'stone_settings', title: 'Stone Settings' },
			{ role: 'sponsorships',   title: 'Sponsorships'   },
		];
		if ( community.some( function ( c ) { return !! sections[ c.role ]; } ) ) {
			blocks.push( sectionHeader( 'Community' ) );
		}
		community.forEach( function ( c ) {
			if ( sections[ c.role ] ) blocks.push( noticeBlock( c.title, sections[ c.role ].lines ) );
		} );

		if ( sections.simcha ) {
			blocks.push( sectionHeader( 'Simcha' ) );
			blocks.push( { type: 'text', css_class: '', content: parasHtml( sections.simcha.lines ) } );
		}

		if ( flyers.length ) {
			// Leave a slot per flyer and keep the names above them as the checklist
			// of what goes where.
			blocks.push( { type: 'text', css_class: '',
				content: '<p><strong>Flyers to add:</strong></p><ul>' +
					flyers.map( function ( f ) { return '<li>' + esc( f ) + '</li>'; } ).join( '' ) + '</ul>' } );
			flyers.forEach( function () { blocks.push( { type: 'image', src: '', href: '', width: '' } ); } );
		}

		if ( sections.dvar_torah ) {
			blocks.push( sectionHeader( "D'var Torah" ) );
			blocks.push( { type: 'text', css_class: '', content: bylineHtml( sections.dvar_torah.lines ) } );
		}

		if ( sections.yahrzeits ) {
			blocks.push( sectionHeader( 'Yahrzeits' ) );
			blocks.push( { type: 'yahrzeit_list', items_text: sections.yahrzeits.text } );
		}

		return { blocks: blocks, sections: sections, flyers: flyers,
			noRole: noRole, report: report, skipped: skipped, error: '' };
	}

	// ── Merge ────────────────────────────────────────────────────────────────
	//
	// Merge mode updates the blocks the email already has rather than building new
	// ones. That is the whole point for the weekly "Shabbat at BES" email: its two
	// service blocks hold a curated library of every service the shuls ever run —
	// most of them hidden on any given week, each with its own colour and standing
	// notes — and its standing sections (BES Care, CRP, Safeguarding, the Daf
	// Hashavua links) appear nowhere in the doc. Appending would bury them and
	// replacing would delete them, so the merge sets this week's times on the
	// items already there, unhides what the doc names, hides what it doesn't, and
	// leaves every block it has no content for untouched.

	function normTitle( text ) {
		return String( text || '' ).toLowerCase().replace( /[^a-z0-9]+/g, ' ' ).replace( /\s+/g, ' ' ).trim();
	}

	// Words that carry no identity, so matching shouldn't weigh them.
	var SVC_STOPWORDS = {
		the: 1, a: 1, an: 1, and: 1, at: 1, for: 1, of: 1, with: 1,
		service: 1, services: 1, shul: 1,
	};

	// The same service is spelled several ways across a year of newsletters, and
	// the doc and the blocks rarely agree. Fold the variants onto one spelling.
	var SVC_SYNONYMS = {
		minchah: 'mincha', minha: 'mincha', mincho: 'mincha', minchoh: 'mincha',
		mariv: 'maariv', arvit: 'maariv', maariv: 'maariv',
		shacharis: 'shacharit', shachris: 'shacharit', shacharith: 'shacharit',
		kabbalas: 'kabbalat', kabbolas: 'kabbalat',
		tefilla: 'tefillah', tefila: 'tefillah', tefillas: 'tefillah',
		childrens: 'children', child: 'children', kids: 'children', kid: 'children',
		womens: 'women', ladies: 'women',
		hashkomo: 'hashkama', hashkoma: 'hashkama', hashkomoh: 'hashkama',
		youths: 'youth', birthdays: 'birthday',
	};

	function svcTokens( label ) {
		return String( label || '' )
			.toLowerCase()
			.replace( /[’'`‘]/g, '' )            // ma'ariv → maariv
			.replace( /&/g, ' and ' )
			.replace( /[^a-z0-9]+/g, ' ' )
			.trim()
			.split( /\s+/ )
			.map( function ( w ) { return SVC_SYNONYMS[ w ] || w; } )
			.filter( function ( w ) { return w && ! SVC_STOPWORDS[ w ]; } );
	}

	function svcKey( label ) { return svcTokens( label ).join( ' ' ); }

	// Jaccard, so a two-word label can't score highly just by sitting inside a
	// six-word one — that case is pass 2's job, with its own length guard.
	function overlap( a, b ) {
		if ( ! a.length || ! b.length ) return 0;
		var seen = {}, hits = 0;
		b.forEach( function ( w ) { seen[ w ] = true; } );
		a.forEach( function ( w ) { if ( seen[ w ] ) hits++; } );
		return hits / ( a.length + b.length - hits );
	}

	// Pair each parsed line with an existing item, in three widening passes so a
	// loose fuzzy hit can never claim an item that a later line matches exactly.
	function matchServiceItems( existing, parsedItems ) {
		var slots = [], subs = [], group = null;
		existing.forEach( function ( item, i ) {
			if ( ! item ) return;
			// Sub-headings are structure, never times — but they do name a group,
			// and the doc sometimes writes one row where the block breaks that group
			// into several items ("Monday - Thursday" against "Mincha Only" and
			// "Ma'ariv Only"). Keep them aside with their members.
			if ( 'sub' === item.kind ) {
				group = { index: i, item: item, key: svcKey( item.label ),
					tokens: svcTokens( item.label ), members: [], hit: false };
				subs.push( group );
				return;
			}
			var slot = { index: i, item: item, key: svcKey( item.label ),
				tokens: svcTokens( item.label ), taken: false, group: group };
			slots.push( slot );
			if ( group ) group.members.push( slot );
		} );

		var pairs   = [];
		var added   = [];
		var pending = ( parsedItems || [] ).filter( function ( p ) { return p && ( p.label || p.time ); } );

		function take( parsedItem, slot ) {
			slot.taken = true;
			pairs.push( { parsed: parsedItem, slot: slot } );
		}

		function freeSlots() {
			return slots.filter( function ( s ) { return ! s.taken; } );
		}

		// 1 — identical keys.
		pending = pending.filter( function ( p ) {
			var key = svcKey( p.label );
			if ( ! key ) return true;
			var hit = freeSlots().filter( function ( s ) { return s.key === key; } )[0];
			if ( ! hit ) return true;
			take( p, hit );
			return false;
		} );

		// 2 — one label contains the other, whole words only: the doc's "Ma'ariv"
		// against the block's "Ma'ariv when Shabbat ends", or its "Kabbalat
		// Shabbat" against "Community Kabbalat Shabbat service".
		pending = pending.filter( function ( p ) {
			var key = svcKey( p.label );
			if ( key.length < 4 ) return true;
			var hit = freeSlots().filter( function ( s ) {
				if ( s.key.length < 4 ) return false;
				return ( ' ' + s.key + ' ' ).indexOf( ' ' + key + ' ' ) !== -1 ||
					( ' ' + key + ' ' ).indexOf( ' ' + s.key + ' ' ) !== -1;
			} )[0];
			if ( ! hit ) return true;
			take( p, hit );
			return false;
		} );

		// 3 — best token overlap, if it clears the threshold.
		pending.forEach( function ( p ) {
			var tokens = svcTokens( p.label );
			var best = null, bestScore = 0;
			freeSlots().forEach( function ( s ) {
				var score = overlap( tokens, s.tokens );
				if ( score > bestScore ) { bestScore = score; best = s; }
			} );
			if ( best && bestScore >= 0.6 ) { take( p, best ); return; }
			added.push( p );
		} );

		// 4 — a line that matched no item may be naming a sub-heading instead. It
		// isn't a new service, so it must not be appended: treat it as "this group
		// is on this week", which spares the group's items from being hidden.
		added = added.filter( function ( p ) {
			var key = svcKey( p.label );
			if ( ! key ) return true;
			var hit = subs.filter( function ( s ) {
				if ( s.hit || ! s.key ) return false;
				return s.key === key ||
					( ' ' + s.key + ' ' ).indexOf( ' ' + key + ' ' ) !== -1 ||
					( ' ' + key + ' ' ).indexOf( ' ' + s.key + ' ' ) !== -1;
			} )[0];
			if ( ! hit ) return true;
			hit.hit = true;
			return false;
		} );

		return { pairs: pairs, added: added, slots: slots, subs: subs };
	}

	// Put one parsed column's times onto one existing column.
	function mergeColumnInto( column, parsedColumn, where, log ) {
		if ( ! column ) return;
		if ( ! Array.isArray( column.items ) ) column.items = [];

		var m = matchServiceItems( column.items, parsedColumn.items );

		m.pairs.forEach( function ( pair ) {
			var item = pair.slot.item;
			// Only overwrite the time when the doc actually gives one. A line that
			// names a service without a time would otherwise blank a standing time
			// that has been right for years.
			if ( pair.parsed.time ) {
				item.time = pair.parsed.time;
			} else {
				log.push( where + ': “' + item.label + '” named with no time — left as “' + ( item.time || 'blank' ) + '”' );
			}
			if ( pair.parsed.notes ) item.notes = pair.parsed.notes;
			if ( item.hidden ) {
				delete item.hidden;
				log.push( where + ': showing “' + item.label + '”' );
			}
		} );

		// Everything the doc didn't name isn't on this week. Hiding rather than
		// deleting is what keeps the library intact for next week.
		m.slots.forEach( function ( slot ) {
			if ( slot.taken || slot.item.hidden ) return;
			// The doc named this item's group rather than the item, so it says
			// nothing either way — leave the group's items alone.
			if ( slot.group && slot.group.hit ) return;
			slot.item.hidden = true;
			log.push( where + ': hiding “' + slot.item.label + '” — not in the doc this week' );
		} );

		m.subs.forEach( function ( s ) {
			if ( ! s.hit ) return;
			var kept = s.members.filter( function ( x ) { return ! x.taken; } ).length;
			if ( ! kept ) return;
			log.push( where + ': “' + s.item.label + '” is on this week, but the doc gives it one line ' +
				'where this block has ' + kept + ' — those ' + kept + ' left as they are, check the times' );
		} );

		// A service the column has never carried goes on the end, visible, where
		// it can be seen and dragged into place.
		m.added.forEach( function ( p ) {
			column.items.push( { label: p.label, color: '', time: p.time || '', notes: p.notes || '' } );
			log.push( where + ': added “' + ( p.label || p.time ) + '” at the end — drag it into place' );
		} );
	}

	// Match the doc's columns to the block's. The email doesn't always use the
	// doc's shape: the live email keeps Friday night as a single Service List
	// where the doc has two columns, so a one-column block takes every parsed
	// column flattened into it and a two-column block pairs its sides by name,
	// falling back to position when the names say nothing.
	function mergeServices( block, section, roleLabel, log ) {
		var parsedCols = ( section.columns || [] ).filter( function ( c ) { return c.items && c.items.length; } );
		if ( ! parsedCols.length ) return;

		if ( 'service_list_two' !== block.type ) {
			// One column: flatten. For Friday night that gives one item per shul,
			// named by the doc's column heading, which is exactly how the live
			// email's Friday Night list is written.
			var flat = [];
			parsedCols.forEach( function ( c ) { flat = flat.concat( c.items ); } );
			mergeColumnInto( block, { items: flat }, roleLabel, log );
			return;
		}

		var taken = {};
		[ 'left', 'right' ].forEach( function ( side ) {
			var target = block[ side ];
			if ( ! target ) return;
			var tKey = svcKey( target.title );
			var pick = -1;

			for ( var i = 0; i < parsedCols.length; i++ ) {
				if ( taken[ i ] ) continue;
				var cKey = svcKey( parsedCols[ i ].title );
				if ( ! tKey || ! cKey ) continue;
				if ( cKey === tKey ||
					( ' ' + cKey + ' ' ).indexOf( ' ' + tKey + ' ' ) !== -1 ||
					( ' ' + tKey + ' ' ).indexOf( ' ' + cKey + ' ' ) !== -1 ) { pick = i; break; }
			}

			if ( pick === -1 ) {
				// Nothing matched by name — take the next column the doc still has,
				// in order, which is right whenever both sides are unnamed or the
				// headings simply differ from the block's.
				for ( var j = 0; j < parsedCols.length; j++ ) {
					if ( ! taken[ j ] ) { pick = j; break; }
				}
				if ( pick !== -1 ) {
					log.push( roleLabel + ': “' + ( parsedCols[ pick ].title || 'unnamed' ) +
						'” → the ' + side + ' column (“' + ( target.title || 'untitled' ) + '”) by position, not by name' );
				}
			}

			if ( pick === -1 ) return;
			taken[ pick ] = true;
			mergeColumnInto( target, parsedCols[ pick ], roleLabel + ' · ' + ( target.title || side ), log );
		} );

		parsedCols.forEach( function ( c, i ) {
			if ( taken[ i ] ) return;
			log.push( roleLabel + ': column “' + ( c.title || 'unnamed' ) + '” had nowhere to go — ' +
				c.items.length + ' time' + ( 1 === c.items.length ? '' : 's' ) + ' left out' );
		} );
	}

	// Shabbat times: the header fields, then one row per label the block carries.
	// The doc offers six rows and the live block keeps two, so unmatched rows are
	// reported rather than added — the block's row list is a design decision.
	function mergeTimes( block, parsedBlock, roleLabel, log ) {
		[ 'parsha', 'subtitle', 'dates', 'hebrew_date' ].forEach( function ( key ) {
			if ( parsedBlock[ key ] ) block[ key ] = parsedBlock[ key ];
		} );

		if ( ! Array.isArray( block.times ) ) block.times = [];
		var rows = block.times.map( function ( row ) {
			return { row: row, key: normTitle( row.label ), taken: false };
		} );

		( parsedBlock.times || [] ).forEach( function ( parsedRow ) {
			var key = normTitle( parsedRow.label );
			var hit = rows.filter( function ( r ) { return ! r.taken && r.key === key; } )[0];
			if ( ! hit ) {
				log.push( roleLabel + ': no “' + parsedRow.label + '” row in this block — ' +
					parsedRow.time + ' left out' );
				return;
			}
			hit.taken = true;
			hit.row.time = parsedRow.time;
		} );

		log.push( roleLabel + ': ' + rows.filter( function ( r ) { return r.taken; } ).length +
			' of ' + rows.length + ' times set' +
			( parsedBlock.parsha ? ', parsha “' + parsedBlock.parsha + '”' : '' ) );
	}

	// ── Finding each section's block ─────────────────────────────────────────
	// An explicit import_role set on the block always wins. Where none is set the
	// merge guesses from type and title — enough to get a first import onto an
	// email nobody has wired up yet, and deliberately silent where a guess could
	// go wrong. A template's section headers are blanked by "Clear all content",
	// so the D'var Torah and Simcha text blocks can't be recognised at all: those
	// need the role set by hand, once, and the report says so.

	var NOTICE_TITLES = [
		{ re: /^mazal tov/,       role: 'mazal_tov' },
		{ re: /^long life/,       role: 'long_life' },
		{ re: /^stone setting/,   role: 'stone_settings' },
		{ re: /^sponsorship/,     role: 'sponsorships' },
		{ re: /^special day/,     role: 'special_days' },
	];

	function guessRole( block, index, blocks ) {
		var title = normTitle( block.title );

		if ( 'shabbat_times' === block.type ) return 'shabbat_times';
		if ( 'yahrzeit_list' === block.type ) return 'yahrzeits';

		if ( 'notice_list' === block.type ) {
			var hit = NOTICE_TITLES.filter( function ( n ) { return n.re.test( title ); } )[0];
			return hit ? hit.role : '';
		}

		if ( 'service_list' === block.type || 'service_list_two' === block.type ) {
			if ( /weekday/.test( title ) ) return 'weekday_services';
			if ( /friday/.test( title ) )  return 'friday_night';
			if ( /shabbat/.test( title ) ) return 'shabbat_services';
			// Untitled service blocks sit under a heading that names them.
			var head = previousHeading( blocks, index );
			if ( /weekday/.test( head ) ) return 'weekday_services';
			if ( /friday/.test( head ) )  return 'friday_night';
			if ( /shabbat/.test( head ) ) return 'shabbat_services';
			return '';
		}

		if ( 'text' === block.type || 'update' === block.type ) {
			if ( /\bwelcome\b/.test( normTitle( block.css_class ) ) ) return 'welcome';
			var heading = previousHeading( blocks, index );
			if ( /d ?var torah/.test( heading ) ) return 'dvar_torah';
			if ( /^simcha/.test( heading ) )      return 'simcha';
			return '';
		}

		return '';
	}

	// The nearest Section Header above a block, for blocks that only make sense
	// under their heading.
	function previousHeading( blocks, index ) {
		for ( var i = index - 1; i >= 0; i-- ) {
			if ( 'section_header' === blocks[ i ].type ) return normTitle( blocks[ i ].title );
		}
		return '';
	}

	// role → { block, guessed }, explicit roles first so a guess can never
	// outrank one. The result is kept outside the blocks themselves: they get
	// JSON-serialised on save, and a bookkeeping flag has no business in there.
	function resolveTargets( blocks ) {
		var targets = {}, claimed = {};

		blocks.forEach( function ( block, i ) {
			if ( ! block.import_role || targets[ block.import_role ] ) return;
			targets[ block.import_role ] = { block: block, guessed: false };
			claimed[ i ] = true;
		} );

		blocks.forEach( function ( block, i ) {
			if ( claimed[ i ] ) return;
			var role = guessRole( block, i, blocks );
			if ( ! role || targets[ role ] ) return;
			targets[ role ] = { block: block, guessed: true };
		} );

		return targets;
	}

	// Apply a week to the blocks already in the editor. Returns a log for the
	// report; `sections` the email has no block for are handed back as leftovers
	// so nothing from the doc is silently dropped.
	function planMerge( blocks, parsed ) {
		var targets   = resolveTargets( blocks );
		var roles     = window.mjmlEbEditor.importRoles();
		var log       = [];
		var leftovers = [];

		Object.keys( parsed.sections ).forEach( function ( role ) {
			var section = parsed.sections[ role ];
			var label   = ( roles[ role ] || { label: role } ).label;
			var target  = targets[ role ];

			if ( ! target ) {
				leftovers.push( { role: role, label: label, section: section } );
				return;
			}
			var block = target.block;
			if ( roles[ role ] && roles[ role ].types.indexOf( block.type ) === -1 ) {
				leftovers.push( { role: role, label: label, section: section, wrongType: block.type } );
				return;
			}

			var via = target.guessed ? label + ' (matched by title)' : label;

			switch ( section.kind ) {
				case 'times':
					mergeTimes( block, section.times, via, log );
					break;
				case 'services':
					mergeServices( block, section, via, log );
					break;
				case 'yahrzeits':
					block.items_text = section.text;
					log.push( via + ': list replaced' );
					break;
				case 'list':
					block.content = listHtml( section.lines );
					log.push( via + ': ' + section.lines.length + ' line' +
						( 1 === section.lines.length ? '' : 's' ) + ' set' );
					break;
				case 'byline':
					block.content = bylineHtml( section.lines );
					log.push( via + ': set, by ' + plainText( section.lines[0] ) );
					break;
				case 'paras':
					block.content = parasHtml( section.lines );
					log.push( via + ': ' + section.lines.length + ' paragraph' +
						( 1 === section.lines.length ? '' : 's' ) + ' set' );
					break;
			}

			// A section the doc filled this week shouldn't stay hidden.
			if ( block.hidden ) {
				delete block.hidden;
				log.push( via + ': block un-hidden' );
			}
		} );

		// A roleable block the doc said nothing about this week — Stone Settings in
		// most weeks — is emptied and hidden, which is what it would be by hand.
		Object.keys( roles ).forEach( function ( role ) {
			if ( parsed.sections[ role ] ) return;
			var target = targets[ role ];
			if ( ! target ) return;
			var block = target.block;
			if ( 'notice_list' !== block.type || block.hidden ) return;
			block.content = listHtml( [] );
			block.hidden  = true;
			log.push( roles[ role ].label + ': nothing in the doc — emptied and hidden' );
		} );

		return { log: log, leftovers: leftovers, targets: targets };
	}

	// ── Modal ────────────────────────────────────────────────────────────────

	function openModal() {
		parsed = null;
		$paste.empty();
		$report.empty().prop( 'hidden', true );
		$insert.prop( 'disabled', true );
		// Always open on merge: it is the weekly job, and the destructive mode
		// should never be the one left armed from last time.
		$( '#mjml-doc-import-mode-merge' ).prop( 'checked', true );
		$( '.mjml-doc-import-leftovers' ).prop( 'hidden', false );
		syncInsertLabel();
		$modal.prop( 'hidden', false );
		setTimeout( function () { $paste.focus(); }, 50 );
	}

	function closeModal() {
		$modal.prop( 'hidden', true );
		$paste.empty();
	}

	function currentMode() {
		return $( 'input[name="mjml-doc-import-mode"]:checked' ).val() || 'merge';
	}

	function wantsLeftovers() {
		return $( '#mjml-doc-import-leftovers' ).is( ':checked' );
	}

	// "Insert blocks" is wrong for a merge, which mostly changes blocks that are
	// already there and may insert nothing at all.
	function syncInsertLabel() {
		var mode = currentMode();
		$insert.text( 'merge' === mode ? 'Update email'
			: ( 'replace' === mode ? 'Replace email' : 'Add blocks' ) );
	}

	// A block for a parsed section the email has no place for, so turning the
	// leftovers option on can't lose the week's content.
	function blockForSection( role, label, section ) {
		switch ( section.kind ) {
			case 'times':     return section.times;
			case 'yahrzeits': return { type: 'yahrzeit_list', items_text: section.text };
			case 'list':      return noticeBlock( label, section.lines );
			case 'byline':    return { type: 'text', css_class: '', content: bylineHtml( section.lines ) };
			case 'paras':     return { type: 'text', css_class: '', content: parasHtml( section.lines ) };
			case 'services':
				return {
					type: 'service_list_two',
					title: section.session || label,
					intro: '',
					left:  section.columns[0] || { title: '', title_color: '', items: [] },
					right: section.columns[1] || { title: '', title_color: '', items: [] },
				};
		}
		return null;
	}

	function list( items ) {
		return '<ul>' + items.map( function ( line ) { return '<li>' + esc( line ) + '</li>'; } ).join( '' ) + '</ul>';
	}

	function renderReport( result ) {
		var html = '';

		if ( result.error ) {
			$report.html( '<p class="mjml-doc-import-error">' + esc( result.error ) + '</p>' ).prop( 'hidden', false );
			$insert.prop( 'disabled', true );
			return;
		}

		var mode = currentMode();

		html += '<p><strong>Read from the doc:</strong></p>' + list( result.report );

		if ( 'merge' === mode ) {
			// Plan against a copy: the preview must not touch the editor's blocks,
			// and the real run recomputes from the same sections on insert.
			var plan = planMerge( JSON.parse( JSON.stringify( window.mjmlEbEditor.getBlocks() ) ), result );

			html += plan.log.length
				? '<p><strong>Changes to this email:</strong></p>' + list( plan.log )
				: '<p class="mjml-doc-import-skipped">Nothing in this email matched the doc. Set “Import from doc” on the blocks that should receive each section.</p>';

			if ( plan.leftovers.length ) {
				html += '<p class="mjml-doc-import-skipped"><strong>No block to update:</strong></p>' +
					'<ul class="mjml-doc-import-skipped">' +
					plan.leftovers.map( function ( l ) {
						return '<li>' + esc( l.label ) + ( l.wrongType
							? ' — assigned to a ' + esc( l.wrongType ) + ' block, which can\'t hold it'
							: ' — no block has this role' ) +
							( wantsLeftovers() ? ' (will be added at the end)' : '' ) + '</li>';
					} ).join( '' ) + '</ul>';
			}

			$insert.prop( 'disabled', ! plan.log.length && ! ( wantsLeftovers() && plan.leftovers.length ) );
		} else {
			html += '<p><strong>' + result.blocks.length + ' blocks</strong> to ' +
				( 'replace' === mode ? 'replace this email with' : 'add at the end' ) + '.</p>';
			$insert.prop( 'disabled', ! result.blocks.length );
		}

		if ( result.flyers.length ) {
			html += '<p class="mjml-doc-import-skipped"><strong>Flyers to upload by hand:</strong></p>' +
				'<ul class="mjml-doc-import-skipped">' +
				result.flyers.map( function ( f ) { return '<li>' + esc( f ) + '</li>'; } ).join( '' ) + '</ul>';
		}

		var left = result.skipped.concat( result.noRole );
		if ( left.length ) {
			html += '<p class="mjml-doc-import-skipped"><strong>Left out:</strong></p>' +
				'<ul class="mjml-doc-import-skipped">' +
				left.map( function ( l ) { return '<li>' + esc( l ) + '</li>'; } ).join( '' ) + '</ul>';
		}

		$report.html( html ).prop( 'hidden', false );
	}

	// Parse a moment after the paste lands, once the browser has put the HTML in.
	$paste.on( 'paste', function () {
		setTimeout( function () {
			parsed = parse( $paste[0] );
			renderReport( parsed );
		}, 30 );
	} );

	// Switching mode or the leftovers option changes what the report says, and the
	// merge preview has to be recomputed against the editor as it stands.
	$( document ).on( 'change', 'input[name="mjml-doc-import-mode"], #mjml-doc-import-leftovers', function () {
		$( '.mjml-doc-import-leftovers' ).prop( 'hidden', 'merge' !== currentMode() );
		syncInsertLabel();
		if ( parsed ) renderReport( parsed );
	} );

	$( '#mjml-doc-import-btn' ).on( 'click', function ( e ) {
		e.preventDefault();
		$( '#mjml-more-menu' ).prop( 'hidden', true );
		$( '#mjml-more-btn' ).attr( 'aria-expanded', 'false' );
		openModal();
	} );

	$( '#mjml-doc-import-cancel, .mjml-doc-import-backdrop' ).on( 'click', function ( e ) {
		e.preventDefault();
		closeModal();
	} );

	$( document ).on( 'keydown', function ( e ) {
		if ( 27 === e.keyCode && ! $modal.prop( 'hidden' ) ) closeModal();
	} );

	$insert.on( 'click', function ( e ) {
		e.preventDefault();
		if ( ! parsed || parsed.error || ! window.mjmlEbEditor ) return;

		var mode = currentMode();

		if ( 'merge' === mode ) {
			// Run the same plan again, this time on the editor's own array. Done on
			// the live blocks rather than on the previewed copy so a change made in
			// the editor while the modal was open isn't quietly thrown away.
			var blocks = window.mjmlEbEditor.getBlocks();
			var plan   = planMerge( blocks, parsed );

			if ( wantsLeftovers() ) {
				plan.leftovers.forEach( function ( l ) {
					var block = blockForSection( l.role, l.label, l.section );
					if ( block ) blocks.push( block );
				} );
			}

			window.mjmlEbEditor.commit();
			closeModal();
			return;
		}

		if ( ! parsed.blocks.length ) return;

		var replace = 'replace' === mode;
		if ( replace && window.mjmlEbEditor.blockCount() &&
			! window.confirm( 'Replace all ' + window.mjmlEbEditor.blockCount() + ' existing blocks with the imported ones?' ) ) {
			return;
		}

		window.mjmlEbEditor.insertBlocks( parsed.blocks, replace );
		closeModal();
	} );

} );
