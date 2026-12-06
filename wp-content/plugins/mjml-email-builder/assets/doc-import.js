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

			out.push( {
				type: 'service_list_two',
				title: session ? session.replace( /^./, function ( c ) { return c.toUpperCase(); } ) : '',
				intro: '',
				left:  columnFrom( leftName,  bodies[0] ),
				right: columnFrom( rightName, bodies[1] ),
			} );

			report.push( 'Two-Col Services — ' + ( session || leftHead ) + ' (' +
				out[ out.length - 1 ].left.items.length + ' / ' +
				out[ out.length - 1 ].right.items.length + ' items)' );
		}

		return out;
	}

	function columnFrom( name, cell ) {
		var color = /croxdale/i.test( name ) ? 'croxdale' : ( /yavneh/i.test( name ) ? 'yavneh' : '' );
		return {
			title: name,
			title_color: color,
			items: textLines( cell ).map( function ( line ) {
				var t = splitTime( line );
				return { label: t.label, color: '', time: t.time, notes: '' };
			} ),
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

		report.push( 'Service List — Weekday Services (' + order.length + ' services, ' +
			( items.length - order.length ) + ' times)' +
			( dupes ? ' · ' + dupes + ' duplicate row' + ( 1 === dupes ? '' : 's' ) + ' dropped' : '' ) );

		return { type: 'service_list', title: 'Weekday Services', intro: '', footnote: '', items: items };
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

	function noticeBlock( title, lines ) {
		return {
			type: 'notice_list',
			title: title,
			content: '<ul>' + lines.map( function ( l ) { return '<li>' + l + '</li>'; } ).join( '' ) + '</ul>',
		};
	}

	function parse( root ) {
		var report  = [];
		var skipped = [];
		var found   = {};
		var services = [];

		var tables = root.querySelectorAll( 'table' );

		if ( ! tables.length ) {
			return { blocks: [], report: [], skipped: [],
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

		// ── Build the email in a fixed order, whatever order the doc was in ──
		var blocks = [];

		blocks.push( { type: 'navbar', label: 'Also in this email:', padding_top: '10px', padding_bottom: '10px' } );

		if ( found['intro'] ) {
			var introLines = htmlLines( found['intro'].body );
			// The rota usually fills in only the writer's name by Monday; the piece
			// itself lands later. Lead with the name and leave the body to write into.
			blocks.push( { type: 'text', css_class: 'welcome',
				content: '<p><strong>' + introLines[0] + '</strong></p>' +
					introLines.slice( 1 ).map( function ( l ) { return '<p>' + l + '</p>'; } ).join( '' ) +
					( introLines.length > 1 ? '' : '<p></p>' ) } );
			report.push( 'Welcome text — intro by ' + $( '<div>' ).html( introLines[0] ).text() );
		}

		if ( found.shabbat || services.length || found.weekday || found['special days'] ) {
			blocks.push( sectionHeader( 'This Shabbat' ) );
		}
		if ( found.shabbat ) blocks.push( found.shabbat );
		services.forEach( function ( s ) { blocks.push( s ); } );
		if ( found.weekday ) blocks.push( found.weekday );
		if ( found['special days'] ) {
			blocks.push( noticeBlock( 'Special Days', htmlLines( found['special days'].body ) ) );
			report.push( 'Notice List — Special Days' );
		}

		var community = [ 'mazal tov', 'long life', 'stone settings', 'sponsorships' ];
		var hasCommunity = community.some( function ( k ) { return !! found[ k ]; } );
		if ( hasCommunity ) blocks.push( sectionHeader( 'Community' ) );
		community.forEach( function ( key ) {
			if ( ! found[ key ] ) return;
			var lines = htmlLines( found[ key ].body );
			blocks.push( noticeBlock( found[ key ].def.title, lines ) );
			report.push( 'Notice List — ' + found[ key ].def.title + ' (' + lines.length + ')' );
		} );

		if ( found['simcha'] ) {
			blocks.push( sectionHeader( 'Simcha' ) );
			blocks.push( { type: 'text', css_class: '',
				content: htmlLines( found['simcha'].body ).map( function ( l ) { return '<p>' + l + '</p>'; } ).join( '' ) } );
			report.push( 'Text — Simcha' );
		}

		if ( found['flyers and events'] ) {
			var flyers = textLines( found['flyers and events'].body );
			// Nothing in the doc carries the artwork, so leave a slot per flyer and
			// keep the names above them as the checklist of what goes where.
			blocks.push( { type: 'text', css_class: '',
				content: '<p><strong>Flyers to add:</strong></p><ul>' +
					flyers.map( function ( f ) { return '<li>' + esc( f ) + '</li>'; } ).join( '' ) + '</ul>' } );
			flyers.forEach( function () { blocks.push( { type: 'image', src: '', href: '', width: '' } ); } );
			report.push( 'Flyers — ' + flyers.length + ' empty Image block' + ( 1 === flyers.length ? '' : 's' ) + ' with a checklist above' );
		}

		if ( found['dvar torah'] ) {
			var dvarLines = htmlLines( found['dvar torah'].body );
			blocks.push( sectionHeader( "D'var Torah" ) );
			blocks.push( { type: 'text', css_class: '',
				content: '<p><strong>' + dvarLines[0] + '</strong></p>' +
					dvarLines.slice( 1 ).map( function ( l ) { return '<p>' + l + '</p>'; } ).join( '' ) +
					( dvarLines.length > 1 ? '' : '<p></p>' ) } );
			report.push( "Text — D'var Torah by " + $( '<div>' ).html( dvarLines[0] ).text() );
		}

		if ( found['yahrzeits'] ) {
			// The doc already writes the day headings as *Shabbat 7 November*, which
			// is the asterisk-for-bold the Yahrzeit block itself understands — so the
			// lines go across untouched.
			var yLines = textLines( found['yahrzeits'].body );
			blocks.push( sectionHeader( 'Yahrzeits' ) );
			blocks.push( { type: 'yahrzeit_list', items_text: yLines.join( '\n' ) } );
			report.push( 'Yahrzeit List — ' + yLines.filter( function ( l ) { return ! /^\*.*\*$/.test( l ); } ).length + ' names' );
		}

		return { blocks: blocks, report: report, skipped: skipped, error: '' };
	}

	// ── Modal ────────────────────────────────────────────────────────────────

	function openModal() {
		parsed = null;
		$paste.empty();
		$report.empty().prop( 'hidden', true );
		$insert.prop( 'disabled', true );
		$modal.prop( 'hidden', false );
		setTimeout( function () { $paste.focus(); }, 50 );
	}

	function closeModal() {
		$modal.prop( 'hidden', true );
		$paste.empty();
	}

	function renderReport( result ) {
		var html = '';

		if ( result.error ) {
			html = '<p class="mjml-doc-import-error">' + esc( result.error ) + '</p>';
			$insert.prop( 'disabled', true );
		} else {
			html += '<p><strong>' + result.blocks.length + ' blocks</strong> ready to insert:</p><ul>';
			result.report.forEach( function ( line ) { html += '<li>' + esc( line ) + '</li>'; } );
			html += '</ul>';
			if ( result.skipped.length ) {
				html += '<p class="mjml-doc-import-skipped"><strong>Left out:</strong></p><ul class="mjml-doc-import-skipped">';
				result.skipped.forEach( function ( line ) { html += '<li>' + esc( line ) + '</li>'; } );
				html += '</ul>';
			}
			$insert.prop( 'disabled', ! result.blocks.length );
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
		if ( ! parsed || ! parsed.blocks.length || ! window.mjmlEbEditor ) return;

		var replace = $( '#mjml-doc-import-replace' ).is( ':checked' );
		if ( replace && window.mjmlEbEditor.blockCount() &&
			! window.confirm( 'Replace all ' + window.mjmlEbEditor.blockCount() + ' existing blocks with the imported ones?' ) ) {
			return;
		}

		window.mjmlEbEditor.insertBlocks( parsed.blocks, replace );
		closeModal();
	} );

} );
