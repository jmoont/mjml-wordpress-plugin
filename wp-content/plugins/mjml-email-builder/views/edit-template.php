<?php
if ( ! defined( 'ABSPATH' ) ) exit;
$is_template = $template && MJML_Post_Type::STATUS_TEMPLATE === $template->post_status;
?>
<div class="wrap mjml-eb-wrap">

	<div class="mjml-eb-topbar">
		<a href="<?php echo esc_url( admin_url( 'admin.php?page=mjml-email-builder' ) ); ?>" class="mjml-eb-back">
			<span class="dashicons dashicons-arrow-left-alt2"></span> <?php esc_html_e( 'Emails', 'mjml-email-builder' ); ?>
		</a>
		<input type="hidden" id="mjml-post-id" value="<?php echo esc_attr( $template ? $template->ID : 0 ); ?>">
		<input type="hidden" id="mjml-post-status" value="<?php echo esc_attr( $template ? $template->post_status : 'publish' ); ?>">
		<input type="text" id="mjml-title" class="mjml-eb-title-input"
		       placeholder="<?php esc_attr_e( 'Email name…', 'mjml-email-builder' ); ?>"
		       value="<?php echo esc_attr( $template ? $template->post_title : '' ); ?>" autocomplete="off">
		<span id="mjml-template-badge" class="mjml-eb-template-badge"<?php echo $is_template ? '' : ' hidden'; ?>><?php esc_html_e( 'Template', 'mjml-email-builder' ); ?></span>
		<span id="mjml-status" class="mjml-eb-save-status"></span>
		<div class="mjml-eb-topbar-actions">
			<label class="mjml-eb-theme-label" for="mjml-theme-select"><?php esc_html_e( 'Theme:', 'mjml-email-builder' ); ?></label>
			<select id="mjml-theme-select"></select>
			<button id="mjml-undo-btn" class="button" disabled title="<?php esc_attr_e( 'Undo to a previous saved version', 'mjml-email-builder' ); ?>">
				<span class="dashicons dashicons-undo"></span>
				<?php esc_html_e( 'Undo', 'mjml-email-builder' ); ?>
			</button>
			<?php /* Template feature disabled (v2.4.3): "Save as template" / "Use this template" removed from the UI — superseded by the per-block hide toggle. Backend handlers remain so existing template posts are preserved. */ ?>
			<button id="mjml-convert-btn" class="button"><?php esc_html_e( 'Render Preview', 'mjml-email-builder' ); ?></button>
			<button id="mjml-copy-btn" class="button button-primary"><?php esc_html_e( 'Copy HTML', 'mjml-email-builder' ); ?></button>

			<?php /* Secondary actions live behind an ellipsis so the topbar leads with Render Preview / Copy HTML. */ ?>
			<div class="mjml-eb-more">
				<button id="mjml-more-btn" class="button" type="button" aria-haspopup="true" aria-expanded="false"
				        aria-label="<?php esc_attr_e( 'More actions', 'mjml-email-builder' ); ?>"
				        title="<?php esc_attr_e( 'More actions', 'mjml-email-builder' ); ?>">
					<span class="dashicons dashicons-ellipsis"></span>
				</button>
				<div id="mjml-more-menu" class="mjml-eb-more-menu" role="menu" hidden>
					<button id="mjml-doc-import-btn" class="mjml-more-item" type="button" role="menuitem"
					        title="<?php esc_attr_e( 'Paste a week from the newsletter doc and build the blocks', 'mjml-email-builder' ); ?>">
						<?php esc_html_e( 'Import from doc', 'mjml-email-builder' ); ?>
					</button>
					<?php /* Restored (v2.4.29). Templatize only accepts a published email; a template offers the reverse. */ ?>
					<?php if ( $template && $is_template ) : ?>
						<button id="mjml-use-template-btn" class="mjml-more-item" type="button" role="menuitem"
						        title="<?php esc_attr_e( 'Start a new email from this template', 'mjml-email-builder' ); ?>">
							<?php esc_html_e( 'Use this template', 'mjml-email-builder' ); ?>
						</button>
					<?php elseif ( $template && 'publish' === $template->post_status ) : ?>
						<button id="mjml-templatize-btn" class="mjml-more-item" type="button" role="menuitem"
						        title="<?php esc_attr_e( 'Save a copy of this email as a reusable template', 'mjml-email-builder' ); ?>">
							<?php esc_html_e( 'Save as template', 'mjml-email-builder' ); ?>
						</button>
					<?php endif; ?>
					<button id="mjml-copy-mjml-btn" class="mjml-more-item" type="button" role="menuitem">
						<?php esc_html_e( 'Copy MJML', 'mjml-email-builder' ); ?>
					</button>
					<button id="mjml-clear-all-btn" class="mjml-more-item is-destructive" type="button" role="menuitem"
					        title="<?php esc_attr_e( 'Blank the content of every block (keeps structure)', 'mjml-email-builder' ); ?>">
						<?php esc_html_e( 'Clear all content', 'mjml-email-builder' ); ?>
					</button>
				</div>
			</div>
		</div>
	</div>

	<?php /* Mirrors the topbar's primary actions once it scrolls out of view. */ ?>
	<div id="mjml-float-actions" class="mjml-eb-float-actions" hidden>
		<button id="mjml-float-undo-btn" class="button" type="button" disabled
		        title="<?php esc_attr_e( 'Undo to a previous saved version', 'mjml-email-builder' ); ?>">
			<span class="dashicons dashicons-undo"></span>
			<?php esc_html_e( 'Undo', 'mjml-email-builder' ); ?>
		</button>
		<button id="mjml-float-convert-btn" class="button" type="button"><?php esc_html_e( 'Render Preview', 'mjml-email-builder' ); ?></button>
		<button id="mjml-float-copy-btn" class="button button-primary" type="button"><?php esc_html_e( 'Copy HTML', 'mjml-email-builder' ); ?></button>
	</div>

	<div id="mjml-warnings" class="mjml-eb-warnings" hidden></div>

	<?php /* Import a week from the newsletter Google Doc. The paste target is a
	         contenteditable rather than a textarea so the clipboard's HTML — the
	         table structure, the bold runs and the links — survives the paste. */ ?>
	<div id="mjml-doc-import" class="mjml-doc-import" hidden>
		<div class="mjml-doc-import-backdrop"></div>
		<div class="mjml-doc-import-dialog" role="dialog" aria-modal="true" aria-labelledby="mjml-doc-import-title">
			<h2 id="mjml-doc-import-title"><?php esc_html_e( 'Import from the newsletter doc', 'mjml-email-builder' ); ?></h2>
			<p class="mjml-doc-import-help">
				<?php esc_html_e( 'Open the week\'s tab in the doc, select everything from "This Shabbat" down to the last box, copy, and paste it below. You\'ll see exactly what would change before anything is applied.', 'mjml-email-builder' ); ?>
			</p>

			<div id="mjml-doc-import-paste" class="mjml-doc-import-paste" contenteditable="true"
			     data-placeholder="<?php esc_attr_e( 'Paste the week here…', 'mjml-email-builder' ); ?>"></div>

			<div id="mjml-doc-import-report" class="mjml-doc-import-report" hidden></div>

			<?php /* Merge is the weekly job: the Thursday email keeps a lot of standing
			         content the doc never mentions, and its service blocks hold a
			         curated library of items that this week's paste only picks from —
			         so updating the blocks in place is the default, and building new
			         ones is the exception. */ ?>
			<div class="mjml-doc-import-modes">
				<label>
					<input type="radio" name="mjml-doc-import-mode" id="mjml-doc-import-mode-merge" value="merge" checked>
					<strong><?php esc_html_e( 'Update this email', 'mjml-email-builder' ); ?></strong>
					<span class="mjml-doc-import-mode-note"><?php esc_html_e( 'Fills in the blocks already here and leaves the rest alone.', 'mjml-email-builder' ); ?></span>
				</label>
				<label>
					<input type="radio" name="mjml-doc-import-mode" value="append">
					<?php esc_html_e( 'Add as new blocks at the end', 'mjml-email-builder' ); ?>
				</label>
				<label>
					<input type="radio" name="mjml-doc-import-mode" value="replace">
					<?php esc_html_e( 'Replace everything in this email', 'mjml-email-builder' ); ?>
				</label>
				<label class="mjml-doc-import-leftovers">
					<input type="checkbox" id="mjml-doc-import-leftovers" checked>
					<?php esc_html_e( 'Add sections that have no block to update at the end', 'mjml-email-builder' ); ?>
				</label>
			</div>

			<div class="mjml-doc-import-actions">
				<span class="mjml-doc-import-spacer"></span>
				<button id="mjml-doc-import-cancel" class="button" type="button"><?php esc_html_e( 'Cancel', 'mjml-email-builder' ); ?></button>
				<button id="mjml-doc-import-insert" class="button button-primary" type="button" disabled>
					<?php esc_html_e( 'Insert blocks', 'mjml-email-builder' ); ?>
				</button>
			</div>
		</div>
	</div>

	<div class="mjml-eb-layout">

		<!-- Block builder -->
		<div class="mjml-eb-builder">

			<div class="mjml-eb-add-blocks">
				<span class="mjml-add-label"><?php esc_html_e( 'Add block', 'mjml-email-builder' ); ?></span>
				<?php
				$block_types = array(
					'navbar'           => 'Navbar',
					'section_header'   => 'Section Header',
					'update'           => 'Update',
					'text'             => 'Text',
					'image'            => 'Image',
					'button'           => 'Button',
					'divider'          => 'Divider',
					'spacer'           => 'Spacer',
					'shabbat_times'    => 'Shabbat Times',
					'service_list'    => 'Service List',
					'service_list_two' => 'Two-Col Services',
					'notice_list'      => 'Notice List',
					'yahrzeit_list'    => 'Yahrzeit List',
					'vibes'            => 'Feature',
					'two_images'       => 'Two-Col Images',
					'raw'              => 'Raw MJML',
				);
				foreach ( $block_types as $type => $label ) : ?>
					<button class="mjml-add-block button" data-type="<?php echo esc_attr( $type ); ?>">
						+ <?php echo esc_html( $label ); ?>
					</button>
				<?php endforeach; ?>
			</div>

			<div id="mjml-blocks-list"></div>

			<p id="mjml-blocks-empty" class="mjml-empty-blocks">
				<?php esc_html_e( 'No blocks yet — use the buttons above to build your email.', 'mjml-email-builder' ); ?>
			</p>
		</div>

		<?php /* Drag to trade width between the builder and the preview; hidden once the layout stacks. */ ?>
		<div class="mjml-eb-resizer" role="separator" aria-orientation="vertical" tabindex="0"
		     aria-label="<?php esc_attr_e( 'Resize preview panel', 'mjml-email-builder' ); ?>"
		     title="<?php esc_attr_e( 'Drag to resize · double-click to reset', 'mjml-email-builder' ); ?>"></div>

		<!-- HTML output -->
		<div class="mjml-eb-output postbox" id="mjml-output-panel" <?php echo empty( $compiled_html ) ? 'style="display:none"' : ''; ?>>
			<div class="postbox-header">
				<h2><?php esc_html_e( 'Preview', 'mjml-email-builder' ); ?></h2>
			</div>
			<div class="inside">
				<iframe id="mjml-preview-frame"
				        <?php if ( ! empty( $compiled_html ) ) : ?>srcdoc="<?php echo esc_attr( $compiled_html ); ?>"<?php endif; ?>
				        sandbox="allow-same-origin"
				        title="Email preview"></iframe>
			</div>
		</div>

	</div>
</div>
