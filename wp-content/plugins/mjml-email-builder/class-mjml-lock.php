<?php
if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * One editor per email.
 *
 * Two things stop two admins overwriting each other's work:
 *
 * 1. A lock. Whoever opens an email first holds it while their tab is open;
 *    Heartbeat renews it every 15 seconds. Anyone else gets the editor in view
 *    only, with the option to take over. The lock belongs to a browser tab (a
 *    random token handed out when the editor page loads), not to a user, so the
 *    same admin with the email open in two tabs counts as two editors.
 *
 * 2. A version counter, bumped on every save. A save must name the version it
 *    was based on, so a tab working from an out-of-date copy — a laptop that
 *    slept through someone else's edits, say — is refused instead of writing
 *    its stale copy over theirs.
 *
 * This is the same idea as WordPress's own post lock (wp_set_post_lock), kept in
 * separate meta because the core lock is per user rather than per tab.
 */
class MJML_Lock {

	const META_LOCK        = '_mjml_lock';
	const META_VERSION     = '_mjml_version';
	const META_LAST_EDITOR = '_mjml_last_editor';
	const NONCE            = 'mjml_eb_lock';
	const TAKE_OVER_ARG    = 'mjml_take_over';

	/** Seconds without a heartbeat before a lock counts as abandoned. */
	const DEFAULT_WINDOW = 300;

	/** Heartbeat interval on the editor page, in seconds. */
	const HEARTBEAT_INTERVAL = 15;

	/** Meta keys a duplicated email must not inherit. */
	const SKIP_ON_COPY = array( self::META_LOCK, self::META_VERSION, self::META_LAST_EDITOR );

	/** @var array|null Lock state for the editor page in this request. */
	private static $page_state = null;

	public static function init(): void {
		add_filter( 'heartbeat_received', array( __CLASS__, 'heartbeat_received' ), 10, 2 );
		add_filter( 'heartbeat_settings', array( __CLASS__, 'heartbeat_settings' ) );
		add_action( 'wp_ajax_mjml_release_lock', array( __CLASS__, 'ajax_release_lock' ) );
	}

	public static function window(): int {
		return max( 30, (int) apply_filters( 'mjml_eb_lock_window', self::DEFAULT_WINDOW ) );
	}

	public static function new_token(): string {
		return wp_generate_password( 24, false );
	}

	// ── Reading and writing the lock ───────────────────────────────────────────

	/**
	 * The current, unexpired lock, or null when nobody holds the email.
	 *
	 * @return array{token:string,user:int,time:int,since:int}|null
	 */
	public static function get( int $post_id ): ?array {
		$lock = get_post_meta( $post_id, self::META_LOCK, true );
		if ( ! is_array( $lock ) || empty( $lock['token'] ) ) return null;
		if ( (int) $lock['time'] < time() - self::window() ) return null;
		return array(
			'token' => (string) $lock['token'],
			'user'  => (int) $lock['user'],
			'time'  => (int) $lock['time'],
			'since' => (int) ( $lock['since'] ?? $lock['time'] ),
		);
	}

	/** Claim or renew the lock for a tab. */
	public static function set( int $post_id, string $token ): void {
		$current = self::get( $post_id );
		$since   = ( $current && $current['token'] === $token ) ? $current['since'] : time();
		update_post_meta( $post_id, self::META_LOCK, array(
			'token' => $token,
			'user'  => get_current_user_id(),
			'time'  => time(),
			'since' => $since,
		) );
	}

	public static function release( int $post_id, string $token ): void {
		$current = self::get( $post_id );
		if ( $current && hash_equals( $current['token'], $token ) ) {
			delete_post_meta( $post_id, self::META_LOCK );
		}
	}

	/** True when a tab other than $token holds a live lock. */
	public static function held_by_other( int $post_id, string $token ): ?array {
		$lock = self::get( $post_id );
		if ( ! $lock ) return null;
		if ( '' !== $token && hash_equals( $lock['token'], $token ) ) return null;
		return $lock;
	}

	public static function version( int $post_id ): int {
		return (int) get_post_meta( $post_id, self::META_VERSION, true );
	}

	/** Record a save: bump the version and note who made it. Returns the new version. */
	public static function bump( int $post_id ): int {
		$next = self::version( $post_id ) + 1;
		update_post_meta( $post_id, self::META_VERSION, $next );
		update_post_meta( $post_id, self::META_LAST_EDITOR, array(
			'user' => get_current_user_id(),
			'time' => time(),
		) );
		return $next;
	}

	/** Who holds a lock, in the shape the editor's JS expects. */
	public static function describe( array $lock ): array {
		$user = get_user_by( 'id', $lock['user'] );
		return array(
			'name'   => $user ? $user->display_name : __( 'Another admin', 'mjml-email-builder' ),
			'isSelf' => get_current_user_id() === $lock['user'],
			'since'  => $lock['since'],
		);
	}

	/** Who saved last, for the "changed somewhere else" message. */
	public static function last_editor( int $post_id ): array {
		$last = get_post_meta( $post_id, self::META_LAST_EDITOR, true );
		$uid  = is_array( $last ) ? (int) $last['user'] : 0;
		$user = $uid ? get_user_by( 'id', $uid ) : null;
		return array(
			'name'   => $user ? $user->display_name : __( 'Another admin', 'mjml-email-builder' ),
			'isSelf' => $uid && get_current_user_id() === $uid,
			'time'   => is_array( $last ) ? (int) $last['time'] : 0,
		);
	}

	// ── Editor page ───────────────────────────────────────────────────────────

	/**
	 * Decide, once per request, whether this page load edits or views the email.
	 * Claims the lock when it is free or when the user asked to take over.
	 */
	public static function page_state( int $post_id ): array {
		if ( null !== self::$page_state ) return self::$page_state;

		$token = self::new_token();
		$state = array(
			'mode'      => 'edit',
			'token'     => $token,
			'version'   => 0,
			'holder'    => null,
			'nonce'     => wp_create_nonce( self::NONCE ),
			'interval'  => self::HEARTBEAT_INTERVAL,
			'listUrl'   => admin_url( 'admin.php?page=mjml-email-builder' ),
			'takeOverUrl' => '',
		);

		if ( $post_id ) {
			$state['version']     = self::version( $post_id );
			// Not wp_nonce_url(): it HTML-escapes the ampersands, and this goes to JS.
			$state['takeOverUrl'] = add_query_arg( array(
				'page'              => 'mjml-eb-edit',
				'id'                => $post_id,
				self::TAKE_OVER_ARG => 1,
				'_wpnonce'          => wp_create_nonce( self::NONCE . '_take_over_' . $post_id ),
			), admin_url( 'admin.php' ) );

			$taking_over = ! empty( $_GET[ self::TAKE_OVER_ARG ] )
				&& isset( $_GET['_wpnonce'] )
				&& wp_verify_nonce( sanitize_text_field( wp_unslash( $_GET['_wpnonce'] ) ), self::NONCE . '_take_over_' . $post_id );

			$other = self::held_by_other( $post_id, $token );
			if ( $other && ! $taking_over ) {
				$state['mode']   = 'view';
				$state['holder'] = self::describe( $other );
			} else {
				self::set( $post_id, $token );
			}
		}

		self::$page_state = $state;
		return $state;
	}

	// ── Heartbeat ──────────────────────────────────────────────────────────────

	public static function heartbeat_settings( array $settings ): array {
		global $pagenow;
		if ( 'admin.php' === $pagenow && isset( $_GET['page'] ) && 'mjml-eb-edit' === $_GET['page'] ) {
			$settings['interval'] = self::HEARTBEAT_INTERVAL;
			// Keep pinging from a background tab, as the classic post editor does:
			// a suspended heartbeat would let the lock lapse under someone still editing.
			$settings['suspension'] = 'disable';
		}
		return $settings;
	}

	/**
	 * Every 15 seconds the editor reports which email it has open and whether it
	 * is editing or viewing; the answer tells it whether that is still true.
	 */
	public static function heartbeat_received( array $response, array $data ): array {
		if ( empty( $data['mjml_lock'] ) || ! is_array( $data['mjml_lock'] ) ) return $response;
		if ( ! current_user_can( 'manage_options' ) ) return $response;

		$req     = $data['mjml_lock'];
		$post_id = absint( $req['post_id'] ?? 0 );
		$token   = sanitize_text_field( (string) ( $req['token'] ?? '' ) );
		$mode    = ( 'view' === ( $req['mode'] ?? '' ) ) ? 'view' : 'edit';
		$version = (int) ( $req['version'] ?? 0 );

		$post = $post_id ? get_post( $post_id ) : null;
		if ( ! $post || MJML_Post_Type::POST_TYPE !== $post->post_type ) {
			$response['mjml_lock'] = array( 'status' => 'gone' );
			return $response;
		}

		$other = self::held_by_other( $post_id, $token );
		$out   = array();

		if ( 'view' === $mode ) {
			$out = $other
				? array( 'status' => 'locked', 'holder' => self::describe( $other ) )
				: array( 'status' => 'free' );
		} elseif ( $other ) {
			$out = array( 'status' => 'lost', 'holder' => self::describe( $other ) );
		} elseif ( self::get( $post_id ) ) {
			// Still ours. No version check here: a save from this tab can land
			// between this ping being sent and read, which would look like a gap.
			self::set( $post_id, $token );
			$out = array( 'status' => 'ok' );
		} elseif ( $version !== self::version( $post_id ) ) {
			// Our lock lapsed and someone saved in the gap: this copy is out of date.
			$out = array( 'status' => 'stale', 'editor' => self::last_editor( $post_id ) );
		} else {
			self::set( $post_id, $token );
			$out = array( 'status' => 'ok' );
		}

		// Fresh nonces, so a tab left open overnight can still save in the morning.
		$out['nonces'] = MJML_Admin::editor_nonces();

		$response['mjml_lock'] = $out;
		return $response;
	}

	// ── Release ───────────────────────────────────────────────────────────────

	/** Sent by sendBeacon as the editor page unloads, so the next person isn't kept waiting. */
	public static function ajax_release_lock(): void {
		check_ajax_referer( self::NONCE, 'nonce' );
		if ( ! current_user_can( 'manage_options' ) ) wp_send_json_error( null, 403 );
		$post_id = absint( $_POST['post_id'] ?? 0 );
		$token   = sanitize_text_field( wp_unslash( $_POST['token'] ?? '' ) );
		if ( $post_id && $token ) self::release( $post_id, $token );
		wp_send_json_success();
	}
}
