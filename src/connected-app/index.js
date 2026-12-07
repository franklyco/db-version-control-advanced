/**
 * Connected Environments admin page — slice A1: shell, role chips, Overview
 * stat cards, explicit runners, Settings (gates + enrollment).
 *
 * Every value on screen comes from the admin REST routes that wrap the CLI
 * inspectors; nothing runs on load except the overview read. Runs are
 * explicit buttons and their summaries are announced in one live region.
 */
import {
	Fragment,
	createRoot,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import apiFetch from '@wordpress/api-fetch';

const CONFIG = window.DBVC_CONNECTED_APP || {};
const NAMESPACE = CONFIG.namespace || 'dbvc/v1';

// Relative paths ('connected/status') are qualified with the plugin namespace; the
// root is the site REST root so both pretty and ?rest_route= permalinks resolve.
apiFetch.use( ( options, next ) => {
	if (
		typeof options.path === 'string' &&
		! options.path.startsWith( '/' )
	) {
		return next( {
			...options,
			path: `/${ NAMESPACE }/${ options.path }`,
		} );
	}
	return next( options );
} );
if ( CONFIG.root ) {
	apiFetch.use( apiFetch.createRootURLMiddleware( CONFIG.root ) );
}
if ( CONFIG.nonce ) {
	apiFetch.use( apiFetch.createNonceMiddleware( CONFIG.nonce ) );
}

const TONES = {
	positive: [
		'synchronized',
		'clean',
		'current',
		'applied',
		'sealed',
		'received',
		'consumed',
		'enabled',
		'present',
		'enrolled',
		'available',
		'ready_gate',
		'acked',
		'released',
		'resolved',
		'published',
		'succeeded',
		'completed',
		'created',
		'complete',
		'verified',
	],
	directional: [
		'outgoing',
		'incoming',
		'ready',
		'requested',
		'open',
		'selected',
		'provisional',
		'approved',
		'running',
		'pending',
		'preparing',
		'changed',
		'updated',
		'new',
	],
	neutral: [
		'converged',
		'noop',
		'baseline_required',
		'observed',
		'classified',
		'disconnected',
		'withdrawn',
		'detached',
		'version_differs',
	],
	caution: [
		'local_drift',
		'behind_version',
		'ahead_version',
		'channel_mismatch',
		'needs_rebase_review',
		'stale',
		'partial',
		'mismatch',
		'held',
		'expiring',
		'migration_required',
		'paused',
		'expired',
		'still_differs',
		'changed_again',
		'cleared',
		'other_hub',
		'no_invitation',
	],
	negative: [
		'conflict',
		'removed',
		'override_changed',
		'failed',
		'compensated',
		'revoked',
		'unresolved',
		'cancelled',
		'emergency_disabled',
		'blocked_other_hub',
		'blocked_expired',
		'blocked_disabled',
	],
	uncertain: [
		'unknown',
		'offline',
		'unsupported',
		'not_observed',
		'incomplete',
		'unavailable',
		'uninitialized',
		'disabled',
	],
};

function toneFor( state ) {
	const key = String( state || '' ).replace( /[\s-]+/g, '_' );
	for ( const tone of Object.keys( TONES ) ) {
		if ( TONES[ tone ].includes( key ) ) {
			return tone;
		}
	}
	return 'neutral';
}

function Badge( { state, children } ) {
	return (
		<span className={ `dbvc-badge dbvc-badge--${ toneFor( state ) }` }>
			{ children || String( state || '' ).replace( /_/g, ' ' ) }
		</span>
	);
}

/**
 * When an environment was last heard from at all (CR-4d): its last poll or its
 * last observation, whichever is later. Falls back to last_contact_at for hubs
 * that predate the field.
 *
 * @param {Object} env Environment or fleet-site row.
 * @return {string} MySQL UTC datetime or ''.
 */
function seenAt( env ) {
	return ( env && ( env.last_seen_at || env.last_contact_at ) ) || '';
}

function relative( iso ) {
	if ( ! iso ) {
		return __( 'never', 'dbvc' );
	}
	const then = new Date(
		iso.includes( 'T' ) ? iso : iso.replace( ' ', 'T' ) + 'Z'
	).getTime();
	if ( Number.isNaN( then ) ) {
		return iso;
	}
	const seconds = Math.round( ( Date.now() - then ) / 1000 );
	if ( seconds < 60 ) {
		return __( 'just now', 'dbvc' );
	}
	if ( seconds < 3600 ) {
		return sprintf(
			/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
			__( '%d min ago', 'dbvc' ),
			Math.round( seconds / 60 )
		);
	}
	if ( seconds < 86400 ) {
		return sprintf(
			/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
			__( '%d h ago', 'dbvc' ),
			Math.round( seconds / 3600 )
		);
	}
	const days = Math.round( seconds / 86400 );
	return sprintf(
		/* translators: %d: number of days */
		_n( '%d day ago', '%d days ago', days, 'dbvc' ),
		days
	);
}

function errorMessage( error ) {
	if ( ! error ) {
		return '';
	}
	if ( error.message ) {
		return error.code
			? `${ error.message } (${ error.code })`
			: error.message;
	}
	return String( error );
}

/**
 * Save a JSON string as a file through a temporary object URL (nothing is sent anywhere).
 *
 * @param {string} json     File contents.
 * @param {string} filename Suggested name.
 */
function downloadJson( json, filename ) {
	const blob = new window.Blob( [ json ], { type: 'application/json' } );
	const url = window.URL.createObjectURL( blob );
	const link = document.createElement( 'a' );
	link.href = url;
	link.download = filename;
	document.body.appendChild( link );
	link.click();
	link.remove();
	window.URL.revokeObjectURL( url );
}

function schedulerText( scheduler ) {
	if ( scheduler.wp_cron_disabled ) {
		return __( 'WP-Cron disabled — external runner required', 'dbvc' );
	}
	if ( scheduler.next_run ) {
		return sprintf(
			/* translators: %s: relative time of the next scheduled run */
			__( 'next run %s', 'dbvc' ),
			relative( scheduler.next_run )
		);
	}
	return __( 'nothing scheduled', 'dbvc' );
}

/**
 * Modal used for content that must be read once (invitation token). Focus moves
 * to the panel on open and returns to the opener on close; Escape closes.
 *
 * @param {Object}   props
 * @param {string}   props.title
 * @param {Function} props.onClose
 * @param {*}        props.children
 */
function Modal( { title, onClose, children } ) {
	const panelRef = useRef( null );
	useEffect( () => {
		const panel = panelRef.current;
		const doc = panel ? panel.ownerDocument : null;
		const opener = doc ? doc.activeElement : null;
		panel?.focus();
		const onKey = ( event ) => {
			if ( event.key === 'Escape' ) {
				onClose();
			}
		};
		doc?.addEventListener( 'keydown', onKey );
		return () => {
			doc?.removeEventListener( 'keydown', onKey );
			if ( opener && typeof opener.focus === 'function' ) {
				opener.focus();
			}
		};
	}, [ onClose ] );
	return (
		<div className="dbvc-ce-modal" role="presentation">
			<div
				className="dbvc-ce-modal__panel"
				role="dialog"
				aria-modal="true"
				aria-labelledby="dbvc-ce-modal-title"
				tabIndex={ -1 }
				ref={ panelRef }
			>
				<h2 id="dbvc-ce-modal-title">{ title }</h2>
				{ children }
			</div>
		</div>
	);
}

/**
 * `enrolled-20260920-939229…` → `enrolled · 9392…` (full value in the title attribute).
 *
 * @param {string} epoch
 * @return {string} Short display form.
 */
function epochShort( epoch ) {
	const value = String( epoch || '' );
	const match = value.match( /^([a-z]+)-\d{8}-([0-9a-f]+)$/ );
	if ( match ) {
		return `${ match[ 1 ] } · ${ match[ 2 ].slice( 0, 6 ) }`;
	}
	return value.length > 18 ? `${ value.slice( 0, 18 ) }…` : value;
}

function absoluteTime( mysql ) {
	if ( ! mysql ) {
		return '—';
	}
	const date = new Date(
		mysql.includes( 'T' ) ? mysql : mysql.replace( ' ', 'T' ) + 'Z'
	);
	return Number.isNaN( date.getTime() ) ? mysql : date.toLocaleString();
}

function untilText( mysql ) {
	const then = new Date( mysql.replace( ' ', 'T' ) + 'Z' ).getTime();
	if ( Number.isNaN( then ) ) {
		return mysql;
	}
	const seconds = Math.round( ( then - Date.now() ) / 1000 );
	if ( seconds <= 0 ) {
		return __( 'expired', 'dbvc' );
	}
	if ( seconds < 3600 ) {
		return sprintf(
			/* translators: %d: minutes until the invitation expires */
			__( 'in %d min', 'dbvc' ),
			Math.max( 1, Math.round( seconds / 60 ) )
		);
	}
	return sprintf(
		/* translators: %d: hours until the invitation expires */
		__( 'in %d h', 'dbvc' ),
		Math.round( seconds / 3600 )
	);
}

/**
 * Hub Environments: registry table with hold / release / revoke, the invitation
 * form (token shown once in a modal, never stored client-side) and the
 * invitations list.
 *
 * @param {Object}   props
 * @param {Object}   props.hub       Hub status report (freshness window).
 * @param {Function} props.notify
 * @param {Function} props.onChanged Reload the overview after a write.
 * @param {Function} props.onCompare Open Compare with this environment as the source.
 */
function Environments( { hub, notify, onChanged, onCompare } ) {
	const [ environments, setEnvironments ] = useState( null );
	const [ invitations, setInvitations ] = useState( [] );
	const [ loading, setLoading ] = useState( true );
	const [ busy, setBusy ] = useState( '' );
	const [ pending, setPending ] = useState( null ); // { id, action, reason }
	const [ invite, setInvite ] = useState( {
		client: '',
		label: '',
		environment: '',
		ttl: 3600,
	} );
	const [ issued, setIssued ] = useState( null );
	const [ copied, setCopied ] = useState( false );
	const [ policy, setPolicy ] = useState( { name: '', text: '' } );
	const [ confirmRevokeInv, setConfirmRevokeInv ] = useState( 0 );
	const policyInput = useRef( null );
	const freshness = Number( hub?.freshness_seconds || 86400 );

	const load = useCallback( async () => {
		setLoading( true );
		try {
			const [ envs, invs ] = await Promise.all( [
				apiFetch( { path: 'agency/environments?limit=200' } ),
				apiFetch( { path: 'agency/invitations?limit=50' } ),
			] );
			setEnvironments( envs.environments || [] );
			setInvitations( invs.invitations || [] );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ notify ] );

	useEffect( () => {
		load();
	}, [ load ] );

	const act = async ( action, id, extra = {} ) => {
		setBusy( `${ action }:${ id }` );
		try {
			const result = await apiFetch( {
				path: `agency/${ action }`,
				method: 'POST',
				data: { environment: id, ...extra },
			} );
			notify(
				'success',
				sprintf(
					/* translators: 1: environment id, 2: resulting status */
					__( '%1$s is now %2$s.', 'dbvc' ),
					result.environment_id || id,
					result.status || action
				)
			);
			setPending( null );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const saveTags = async ( env ) => {
		setBusy( `tags:${ env.environment_id }` );
		try {
			const result = await apiFetch( {
				path: 'agency/environment-tag',
				method: 'POST',
				data: {
					environment: env.environment_id,
					tags: pending?.tags || '',
					mode: 'set',
				},
			} );
			notify(
				'success',
				sprintf(
					/* translators: 1: environment id, 2: resulting tag list */
					__( '%1$s tags: %2$s', 'dbvc' ),
					result.environment_id || env.environment_id,
					( result.tags || [] ).join( ', ' ) || __( '(none)', 'dbvc' )
				)
			);
			setPending( null );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const reassignClient = async ( env ) => {
		const client = ( pending?.client || '' ).trim();
		if ( ! client ) {
			notify( 'error', __( 'Enter a client id.', 'dbvc' ) );
			return;
		}
		setBusy( `reassign:${ env.environment_id }` );
		try {
			const result = await apiFetch( {
				path: 'agency/environment-reassign',
				method: 'POST',
				data: { environment: env.environment_id, client },
			} );
			notify(
				'success',
				sprintf(
					/* translators: 1: environment id, 2: client id */
					__( '%1$s moved to client %2$s.', 'dbvc' ),
					result.environment_id || env.environment_id,
					result.client_id || client
				)
			);
			setPending( null );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const createInvitation = async ( event ) => {
		event.preventDefault();
		if ( busy === 'invite' ) {
			return;
		}
		setBusy( 'invite' );
		try {
			const result = await apiFetch( {
				path: 'agency/invite',
				method: 'POST',
				data: {
					client: invite.client.trim(),
					label: invite.label.trim(),
					environment: invite.environment.trim(),
					ttl: Number( invite.ttl ) || 3600,
				},
			} );
			setIssued( result );
			setCopied( false );
			setInvite( { ...invite, label: '', environment: '' } );
			await load();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const closeIssued = useCallback( () => setIssued( null ), [] );

	const pickPolicy = ( event ) => {
		const file = event.target.files && event.target.files[ 0 ];
		setPolicy( { name: '', text: '' } );
		if ( ! file ) {
			return;
		}
		if ( file.size > 65536 ) {
			notify(
				'error',
				__(
					'The policy file is larger than the 65536 byte limit.',
					'dbvc'
				)
			);
			event.target.value = '';
			return;
		}
		const reader = new window.FileReader();
		reader.onload = () =>
			setPolicy( {
				name: file.name,
				text: String( reader.result || '' ),
			} );
		reader.readAsText( file );
	};

	const downloadSetupFile = async () => {
		if ( busy === 'setup' || ! invite.client.trim() ) {
			return;
		}
		setBusy( 'setup' );
		try {
			const result = await apiFetch( {
				path: 'agency/setup-file',
				method: 'POST',
				data: {
					client: invite.client.trim(),
					label: invite.label.trim(),
					environment: invite.environment.trim(),
					ttl: Number( invite.ttl ) || 86400,
					policy: policy.text,
				},
			} );
			downloadJson( result.json, result.filename );
			notify(
				'success',
				sprintf(
					/* translators: 1: invitation id, 2: client id, 3: expiry time */
					__(
						'Setup file downloaded (invitation #%1$d for %2$s, expires %3$s). It holds a single-use invitation: send it privately and revoke it below if it is not used.',
						'dbvc'
					),
					result.invitation_id,
					result.client_id,
					absoluteTime( result.expires_at )
				)
			);
			setInvite( { ...invite, label: '', environment: '' } );
			await load();
		} catch ( err ) {
			const details = ( err?.data?.errors || [] ).join( ' ' );
			notify(
				'error',
				details
					? `${ errorMessage( err ) } ${ details }`
					: errorMessage( err )
			);
		}
		setBusy( '' );
	};

	const revokeInvitation = async ( id ) => {
		if ( confirmRevokeInv !== id ) {
			setConfirmRevokeInv( id );
			return;
		}
		setConfirmRevokeInv( 0 );
		setBusy( `inv:${ id }` );
		try {
			await apiFetch( {
				path: 'agency/invitation-revoke',
				method: 'POST',
				data: { invitation: id },
			} );
			notify(
				'success',
				sprintf(
					/* translators: %d: invitation id */
					__( 'Invitation #%d revoked.', 'dbvc' ),
					id
				)
			);
			await load();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const copyCommand = async () => {
		const command = `wp dbvc connected enroll --hub=${ issued.hub_url } --token=${ issued.token }`;
		try {
			await window.navigator.clipboard.writeText( command );
			setCopied( true );
		} catch ( err ) {
			notify(
				'error',
				__(
					'Copy failed; select the command and copy it manually.',
					'dbvc'
				)
			);
		}
	};

	const fresh = ( env ) => {
		if ( ! seenAt( env ) ) {
			return null;
		}
		const then = new Date(
			seenAt( env ).replace( ' ', 'T' ) + 'Z'
		).getTime();
		return Date.now() - then <= freshness * 1000;
	};

	const rowActions = ( env ) => {
		const key = ( action ) => `${ action }:${ env.environment_id }`;
		if ( pending && pending.id === env.environment_id ) {
			if ( pending.action === 'hold' ) {
				return (
					<div className="dbvc-ce-rowconfirm">
						<label
							className="screen-reader-text"
							htmlFor={ `dbvc-ce-hold-${ env.environment_id }` }
						>
							{ __( 'Hold reason', 'dbvc' ) }
						</label>
						<input
							id={ `dbvc-ce-hold-${ env.environment_id }` }
							type="text"
							maxLength={ 100 }
							placeholder={ __( 'reason (optional)', 'dbvc' ) }
							value={ pending.reason }
							onChange={ ( e ) =>
								setPending( {
									...pending,
									reason: e.target.value,
								} )
							}
						/>
						<button
							type="button"
							className="btn btn--small btn--primary"
							disabled={ busy === key( 'hold' ) }
							onClick={ () =>
								act( 'hold', env.environment_id, {
									reason: pending.reason,
								} )
							}
						>
							{ __( 'Hold', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--small btn--ghost"
							onClick={ () => setPending( null ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
					</div>
				);
			}
			if ( pending.action === 'reassign' ) {
				return (
					<div className="dbvc-ce-rowconfirm">
						<label
							className="screen-reader-text"
							htmlFor={ `dbvc-ce-client-${ env.environment_id }` }
						>
							{ __( 'New client id', 'dbvc' ) }
						</label>
						<input
							id={ `dbvc-ce-client-${ env.environment_id }` }
							type="text"
							maxLength={ 64 }
							placeholder={ __( 'client id', 'dbvc' ) }
							value={ pending.client }
							onChange={ ( e ) =>
								setPending( {
									...pending,
									client: e.target.value,
								} )
							}
						/>
						<button
							type="button"
							className="btn btn--small btn--primary"
							disabled={ busy === key( 'reassign' ) }
							onClick={ () => reassignClient( env ) }
						>
							{ __( 'Reassign', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--small btn--ghost"
							onClick={ () => setPending( null ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
					</div>
				);
			}
			if ( pending.action === 'tags' ) {
				return (
					<div className="dbvc-ce-rowconfirm">
						<label
							className="screen-reader-text"
							htmlFor={ `dbvc-ce-tags-${ env.environment_id }` }
						>
							{ __( 'Segment tags', 'dbvc' ) }
						</label>
						<input
							id={ `dbvc-ce-tags-${ env.environment_id }` }
							type="text"
							maxLength={ 400 }
							placeholder={ __(
								'tags, comma-separated (e.g. production, dental)',
								'dbvc'
							) }
							value={ pending.tags }
							onChange={ ( e ) =>
								setPending( {
									...pending,
									tags: e.target.value,
								} )
							}
						/>
						<button
							type="button"
							className="btn btn--small btn--primary"
							disabled={ busy === key( 'tags' ) }
							onClick={ () => saveTags( env ) }
						>
							{ __( 'Save tags', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--small btn--ghost"
							onClick={ () => setPending( null ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
					</div>
				);
			}
			return (
				<div
					className="dbvc-ce-rowconfirm"
					role="alertdialog"
					aria-label={ __( 'Confirm revoke', 'dbvc' ) }
				>
					<span>
						{ __(
							'Revoke credential? The site must re-enroll.',
							'dbvc'
						) }
					</span>
					<button
						type="button"
						className="btn btn--small btn--danger"
						disabled={ busy === key( 'revoke' ) }
						onClick={ () => act( 'revoke', env.environment_id ) }
					>
						{ __( 'Revoke', 'dbvc' ) }
					</button>
					<button
						type="button"
						className="btn btn--small btn--ghost"
						onClick={ () => setPending( null ) }
					>
						{ __( 'Cancel', 'dbvc' ) }
					</button>
				</div>
			);
		}
		if ( env.status === 'revoked' ) {
			return (
				<span className="subtle">
					{ __( 'must re-enroll', 'dbvc' ) }
				</span>
			);
		}
		return (
			<>
				{ env.status === 'held' ? (
					<button
						type="button"
						className="btn btn--small"
						disabled={ busy === key( 'release' ) }
						onClick={ () => act( 'release', env.environment_id ) }
					>
						{ __( 'Release hold', 'dbvc' ) }
					</button>
				) : (
					<button
						type="button"
						className="btn btn--small btn--ghost"
						onClick={ () =>
							setPending( {
								id: env.environment_id,
								action: 'hold',
								reason: '',
							} )
						}
					>
						{ __( 'Hold', 'dbvc' ) }
					</button>
				) }
				<button
					type="button"
					className="btn btn--small btn--danger"
					onClick={ () =>
						setPending( {
							id: env.environment_id,
							action: 'revoke',
						} )
					}
				>
					{ __( 'Revoke', 'dbvc' ) }
				</button>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ () =>
						setPending( {
							id: env.environment_id,
							action: 'reassign',
							client: env.client_id || '',
						} )
					}
				>
					{ __( 'Reassign client…', 'dbvc' ) }
				</button>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ () => onCompare( env.environment_id ) }
				>
					{ __( 'Compare…', 'dbvc' ) }
				</button>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ () =>
						setPending( {
							id: env.environment_id,
							action: 'tags',
							tags: ( env.tags || [] ).join( ', ' ),
						} )
					}
				>
					{ __( 'Tags…', 'dbvc' ) }
				</button>
			</>
		);
	};

	const tagChips = ( env ) => {
		const tags = env.tags || [];
		if ( tags.length === 0 ) {
			return <span className="subtle">—</span>;
		}
		return (
			<span className="dbvc-ce-tagchips">
				{ tags.map( ( tag ) => (
					<span className="dbvc-ce-tag" key={ tag }>
						{ tag }
					</span>
				) ) }
			</span>
		);
	};

	return (
		<div className="dbvc-ce-grid dbvc-ce-grid--wide">
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Environments', 'dbvc' ) }</h2>
					<span className="dbvc-ce-asof">
						{ __(
							'last contact = last authenticated request from the site',
							'dbvc'
						) }
					</span>
				</div>
				{ loading && environments === null && (
					<p className="dbvc-ce-loading">
						{ __( 'Loading…', 'dbvc' ) }
					</p>
				) }
				{ environments && environments.length === 0 && (
					<p className="dbvc-ce-empty">
						{ __(
							'No environments enrolled yet. Create an invitation and run the enroll command on the site.',
							'dbvc'
						) }
					</p>
				) }
				{ environments && environments.length > 0 && (
					<table className="widefat striped">
						<thead>
							<tr>
								<th>{ __( 'Environment', 'dbvc' ) }</th>
								<th>{ __( 'Client', 'dbvc' ) }</th>
								<th>{ __( 'Segments', 'dbvc' ) }</th>
								<th>{ __( 'Status', 'dbvc' ) }</th>
								<th>{ __( 'Epoch', 'dbvc' ) }</th>
								<th>{ __( 'Last contact', 'dbvc' ) }</th>
								<th className="num">
									{ __( 'Received', 'dbvc' ) }
								</th>
								<th>
									<span className="screen-reader-text">
										{ __( 'Actions', 'dbvc' ) }
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{ environments.map( ( env ) => {
								const isFresh = fresh( env );
								return (
									<tr key={ env.environment_id }>
										<td>
											<span className="obj">
												{ env.label ||
													env.environment_id }
											</span>
											<code>{ env.environment_id }</code>
											{ env.enrolled_site_url && (
												<span
													className="subtle"
													style={ {
														display: 'block',
													} }
												>
													{ env.enrolled_site_url }
												</span>
											) }
										</td>
										<td>{ env.client_id }</td>
										<td>{ tagChips( env ) }</td>
										<td>
											<Badge state={ env.status } />{ ' ' }
											{ env.hold_reason && (
												<span className="subtle">
													{ env.hold_reason }
												</span>
											) }
										</td>
										<td>
											<code
												className="dbvc-ce-epoch"
												title={ env.current_epoch }
											>
												{ epochShort(
													env.current_epoch
												) }
											</code>
										</td>
										<td>
											<span
												title={ absoluteTime(
													seenAt( env )
												) }
											>
												{ relative( seenAt( env ) ) }
											</span>{ ' ' }
											{ isFresh === true && (
												<span className="subtle">
													{ __( 'fresh', 'dbvc' ) }
												</span>
											) }
											{ isFresh === false && (
												<Badge state="stale" />
											) }
										</td>
										<td className="num">
											{ Number(
												env.received_events || 0
											).toLocaleString() }
										</td>
										<td className="dbvc-ce-actions">
											{ rowActions( env ) }
										</td>
									</tr>
								);
							} ) }
						</tbody>
					</table>
				) }
			</div>
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Invite an environment', 'dbvc' ) }</h2>
					</div>
					<p className="dbvc-ce-empty" style={ { paddingTop: 0 } }>
						{ __(
							'Creates a single-use, expiring invitation. The token is shown once, right here; the hub keeps only its hash.',
							'dbvc'
						) }
					</p>
					<form
						className="dbvc-ce-inv-form"
						onSubmit={ createInvitation }
					>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-inv-client">
								{ __( 'Client id', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-inv-client"
								type="text"
								required
								pattern="[A-Za-z0-9._:-]{1,64}"
								value={ invite.client }
								onChange={ ( e ) =>
									setInvite( {
										...invite,
										client: e.target.value,
									} )
								}
							/>
							<p className="description">
								{ __(
									'Bounded ASCII identifier, e.g. client-a.',
									'dbvc'
								) }
							</p>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-inv-label">
								{ __( 'Label', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-inv-label"
								type="text"
								maxLength={ 120 }
								placeholder={ __( 'Client A staging', 'dbvc' ) }
								value={ invite.label }
								onChange={ ( e ) =>
									setInvite( {
										...invite,
										label: e.target.value,
									} )
								}
							/>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-inv-env">
								{ __( 'Fixed environment id', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-inv-env"
								type="text"
								pattern="[A-Za-z0-9._:-]{1,64}"
								placeholder={ __( 'optional', 'dbvc' ) }
								value={ invite.environment }
								onChange={ ( e ) =>
									setInvite( {
										...invite,
										environment: e.target.value,
									} )
								}
							/>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-inv-ttl">
								{ __( 'Valid for (seconds)', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-inv-ttl"
								type="number"
								min={ 60 }
								max={ 604800 }
								value={ invite.ttl }
								onChange={ ( e ) =>
									setInvite( {
										...invite,
										ttl: e.target.value,
									} )
								}
							/>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-inv-policy">
								{ __( 'Connector policy (optional)', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-inv-policy"
								ref={ policyInput }
								type="file"
								accept="application/json,.json"
								onChange={ pickPolicy }
							/>
							<p className="description">
								{ policy.name
									? sprintf(
											/* translators: %s: file name */
											__(
												'%s will be carried in the setup file.',
												'dbvc'
											),
											policy.name
									  )
									: __(
											'For “Download setup file”: a configuration exported from a configured client site (Settings → Download configuration). Without one the file only turns the connector on.',
											'dbvc'
									  ) }
							</p>
						</div>
						<p className="dbvc-ce__actions">
							<button
								type="submit"
								className="btn btn--primary"
								aria-busy={ busy === 'invite' }
							>
								{ __( 'Create invitation', 'dbvc' ) }
							</button>
							<button
								type="button"
								className="btn btn--ghost"
								aria-busy={ busy === 'setup' }
								disabled={ !! busy || ! invite.client.trim() }
								onClick={ downloadSetupFile }
							>
								{ busy === 'setup'
									? __( 'Preparing…', 'dbvc' )
									: __( 'Download setup file', 'dbvc' ) }
							</button>
						</p>
						<p className="description">
							{ __(
								'A setup file carries this hub’s URL, the new invitation and the connector policy for one new site, which imports it under Settings → Import configuration. It never carries another site’s identity.',
								'dbvc'
							) }
						</p>
					</form>
				</div>
				<div className="dbvc-tools-panel" style={ { marginTop: 12 } }>
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Invitations', 'dbvc' ) }</h2>
						<span className="dbvc-ce-asof">
							{ __( 'tokens are never listed', 'dbvc' ) }
						</span>
					</div>
					{ invitations.length === 0 ? (
						<p className="dbvc-ce-empty">
							{ __( 'No invitations yet.', 'dbvc' ) }
						</p>
					) : (
						<table className="widefat striped">
							<thead>
								<tr>
									<th>{ __( 'Id', 'dbvc' ) }</th>
									<th>{ __( 'Client', 'dbvc' ) }</th>
									<th>{ __( 'State', 'dbvc' ) }</th>
									<th>{ __( 'Expires', 'dbvc' ) }</th>
									<th>
										<span className="screen-reader-text">
											{ __( 'Actions', 'dbvc' ) }
										</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{ invitations.map( ( inv ) => (
									<tr key={ inv.invitation_id }>
										<td>{ inv.invitation_id }</td>
										<td>
											{ inv.client_id }
											{ inv.environment_label && (
												<span className="subtle">
													{ ' ' }
													· { inv.environment_label }
												</span>
											) }
											{ inv.environment_id && (
												<code>
													{ ' ' }
													{ inv.environment_id }
												</code>
											) }
										</td>
										<td>
											<Badge state={ inv.state } />
											{ inv.consumed_environment_id && (
												<span className="subtle">
													{ ' ' }
													{
														inv.consumed_environment_id
													}
												</span>
											) }
										</td>
										<td
											title={ absoluteTime(
												inv.expires_at
											) }
										>
											{ inv.state === 'open'
												? untilText( inv.expires_at )
												: absoluteTime(
														inv.expires_at
												  ) }
										</td>
										<td className="dbvc-ce-actions">
											{ inv.state === 'open' && (
												<button
													type="button"
													className="btn btn--ghost btn--small"
													disabled={ !! busy }
													onClick={ () =>
														revokeInvitation(
															inv.invitation_id
														)
													}
												>
													{ confirmRevokeInv ===
													inv.invitation_id
														? __(
																'Confirm revoke',
																'dbvc'
														  )
														: __(
																'Revoke',
																'dbvc'
														  ) }
												</button>
											) }
										</td>
									</tr>
								) ) }
							</tbody>
						</table>
					) }
				</div>
			</div>
			{ issued && (
				<Modal
					title={ __(
						'Invitation created — copy the token now',
						'dbvc'
					) }
					onClose={ closeIssued }
				>
					<p>
						{ sprintf(
							/* translators: 1: invitation id, 2: client id, 3: expiry time */
							__(
								'Invitation #%1$d for %2$s. It expires %3$s and is shown only here: closing this dialog discards it.',
								'dbvc'
							),
							issued.invitation_id,
							issued.client_id,
							absoluteTime( issued.expires_at )
						) }
					</p>
					<p style={ { margin: '8px 0 0' } }>
						<strong>
							{ __( 'Run on the site to enroll:', 'dbvc' ) }
						</strong>
					</p>
					<code className="dbvc-ce-secret">
						{ `wp dbvc connected enroll --hub=${ issued.hub_url } --token=${ issued.token }` }
					</code>
					<p className="dbvc-ce-empty" style={ { padding: 0 } }>
						{ __(
							"Or paste the hub URL and token into the site's Connected Environments → Settings → Enrollment form.",
							'dbvc'
						) }
					</p>
					<div className="dbvc-ce-modal__foot">
						<button
							type="button"
							className="btn"
							onClick={ copyCommand }
						>
							{ copied
								? __( 'Copied', 'dbvc' )
								: __( 'Copy command', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--primary"
							onClick={ closeIssued }
						>
							{ __( 'Done', 'dbvc' ) }
						</button>
					</div>
				</Modal>
			) }
		</div>
	);
}

const COMPARE_STATES = [
	'synchronized',
	'outgoing',
	'incoming',
	'converged',
	'conflict',
	'baseline_required',
	'unknown',
];

const DOMAINS = [ 'bricks.global_class', 'bricks.variable', 'wp.service' ];
// Per-object profiles the connector reports for each domain (DomainRegistry / ServicePostObserver).
const DOMAIN_PROFILES = {
	'bricks.global_class': 'bricks-global-class-v1',
	'bricks.variable': 'bricks-variable-v1',
	'wp.service': 'wp-service-v1',
};

function hashCell( value ) {
	if ( ! value ) {
		return <span className="subtle">—</span>;
	}
	return (
		<code className="dbvc-ce-hash">{ String( value ).slice( 0, 8 ) }…</code>
	);
}

/**
 * Right-anchored object drawer: identity, both sides' projections, baselines
 * and recent events for one instance UID. No backdrop; Escape closes and focus
 * returns to the opener.
 *
 * @param {Object}   props
 * @param {Object}   props.object  { domain, instance_uid, profile, pairing, source, target, row }
 * @param {Function} props.onClose
 * @param {Function} props.notify
 */
function ObjectDrawer( { object, onClose, notify } ) {
	const panelRef = useRef( null );
	const [ data, setData ] = useState( null );
	const { domain, instance_uid: uid, source, target, row } = object;

	useEffect( () => {
		const panel = panelRef.current;
		const doc = panel ? panel.ownerDocument : null;
		const opener = doc ? doc.activeElement : null;
		panel?.focus();
		const onKey = ( event ) => {
			if ( event.key === 'Escape' ) {
				onClose();
			}
		};
		doc?.addEventListener( 'keydown', onKey );
		return () => {
			doc?.removeEventListener( 'keydown', onKey );
			if ( opener && typeof opener.focus === 'function' ) {
				opener.focus();
			}
		};
	}, [ onClose ] );

	useEffect( () => {
		let cancelled = false;
		( async () => {
			try {
				const q = `&instance=${ encodeURIComponent( uid ) }`;
				const [
					sourceProjections,
					targetProjections,
					baselines,
					sourceEvents,
					targetEvents,
				] = await Promise.all( [
					apiFetch( {
						path: `agency/projections?environment=${ encodeURIComponent(
							source
						) }${ q }`,
					} ),
					apiFetch( {
						path: `agency/projections?environment=${ encodeURIComponent(
							target
						) }${ q }`,
					} ),
					apiFetch( { path: `agency/baselines?limit=50${ q }` } ),
					apiFetch( {
						path: `agency/events?environment=${ encodeURIComponent(
							source
						) }&limit=500${ q }`,
					} ),
					apiFetch( {
						path: `agency/events?environment=${ encodeURIComponent(
							target
						) }&limit=500${ q }`,
					} ),
				] );
				if ( ! cancelled ) {
					setData( {
						projections: [
							...sourceProjections.projections,
							...targetProjections.projections,
						].filter( ( p ) => p.domain === domain ),
						baselines: baselines.baselines.filter(
							( b ) => b.domain === domain
						),
						events: [
							...sourceEvents.events,
							...targetEvents.events,
						]
							.filter( ( e ) => e.domain === domain )
							.sort( ( a, b ) =>
								b.received_at > a.received_at ? 1 : -1
							)
							.slice( 0, 12 ),
					} );
				}
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
		} )();
		return () => {
			cancelled = true;
		};
	}, [ domain, uid, source, target, notify ] );

	return (
		<aside
			className="dbvc-ce dbvc-ce-drawer"
			aria-labelledby="dbvc-ce-drawer-title"
			tabIndex={ -1 }
			ref={ panelRef }
		>
			<div className="dbvc-ce-drawer__head">
				<div>
					<h2 id="dbvc-ce-drawer-title">{ uid }</h2>
					<code>
						{ domain } · { row.profile }
					</code>
				</div>
				<button
					type="button"
					className="dbvc-ce-close"
					aria-label={ __( 'Close', 'dbvc' ) }
					onClick={ onClose }
				>
					×
				</button>
			</div>
			<div className="dbvc-ce-drawer__body">
				<h3>{ __( 'Identity', 'dbvc' ) }</h3>
				<dl className="dbvc-ce-kv">
					<dt>{ __( 'Pair', 'dbvc' ) }</dt>
					<dd>
						<code>{ source }</code> → <code>{ target }</code>
					</dd>
					<dt>{ __( 'Pairing', 'dbvc' ) }</dt>
					<dd>
						{ row.pairing }
						{ row.pairing === 'link' && row.target_instance_uid && (
							<>
								{ ' ' }
								→ <code>{ row.target_instance_uid }</code>
							</>
						) }
					</dd>
					<dt>{ __( 'State', 'dbvc' ) }</dt>
					<dd>
						<Badge state={ row.state } />{ ' ' }
						{ row.reasons && (
							<span className="subtle">{ row.reasons }</span>
						) }
					</dd>
					<dt>{ __( 'Name', 'dbvc' ) }</dt>
					<dd className="subtle">
						{ __(
							'not reported (the hub receives hashes and identities only)',
							'dbvc'
						) }
					</dd>
				</dl>
				<h3>{ __( 'Now', 'dbvc' ) }</h3>
				{ ! data && (
					<p className="dbvc-ce-loading">
						{ __( 'Loading…', 'dbvc' ) }
					</p>
				) }
				{ data && data.projections.length === 0 && (
					<p className="dbvc-ce-empty">
						{ __( 'No projection on either side.', 'dbvc' ) }
					</p>
				) }
				{ data &&
					data.projections.map( ( p ) => (
						<dl
							className="dbvc-ce-kv"
							key={ `${ p.environment_id }-${ p.profile }-${ p.instance_uid }` }
							style={ { marginBottom: 8 } }
						>
							<dt>
								<code>{ p.environment_id }</code>
							</dt>
							<dd>
								{ p.profile } · { hashCell( p.hash ) }
							</dd>
							<dt>{ __( 'Exists · complete', 'dbvc' ) }</dt>
							<dd>
								{ p.exists } · { p.complete }
							</dd>
							<dt>{ __( 'Observed', 'dbvc' ) }</dt>
							<dd>
								{ sprintf(
									/* translators: %d: observation sequence number */
									__( 'sequence %d', 'dbvc' ),
									p.observed_sequence
								) }{ ' ' }
								·{ ' ' }
								<span title={ absoluteTime( p.observed_at ) }>
									{ relative( p.observed_at ) }
								</span>
							</dd>
						</dl>
					) ) }
				<h3>{ __( 'Baselines', 'dbvc' ) }</h3>
				{ data && data.baselines.length === 0 && (
					<p className="dbvc-ce-empty">
						{ __( 'None confirmed.', 'dbvc' ) }
					</p>
				) }
				{ data && data.baselines.length > 0 && (
					<dl className="dbvc-ce-kv">
						{ data.baselines.map( ( b ) => (
							<Fragment key={ b.baseline_id }>
								<dt>
									<code>{ b.source }</code> →{ ' ' }
									<code>{ b.target }</code>
								</dt>
								<dd>
									{ hashCell( b.baseline_hash ) } ·{ ' ' }
									{ b.profile } ·{ ' ' }
									<span
										title={ absoluteTime( b.confirmed_at ) }
									>
										{ relative( b.confirmed_at ) }
									</span>
									{ b.note && (
										<span className="subtle">
											{ ' ' }
											· { b.note }
										</span>
									) }
								</dd>
							</Fragment>
						) ) }
					</dl>
				) }
				<h3>{ __( 'Recent events', 'dbvc' ) }</h3>
				{ data && data.events.length === 0 && (
					<p className="dbvc-ce-empty">
						{ __( 'No events received for this object.', 'dbvc' ) }
					</p>
				) }
				{ data && data.events.length > 0 && (
					<dl className="dbvc-ce-kv">
						{ data.events.map( ( e ) => (
							<Fragment
								key={ `${ e.environment_id }-${ e.installation_epoch }-${ e.event_id }` }
							>
								<dt>
									<code>{ e.environment_id }</code> #
									{ e.sequence }
								</dt>
								<dd>
									{ e.profile } · { hashCell( e.hash ) } ·{ ' ' }
									{ e.exists === 'no'
										? __( 'absent', 'dbvc' )
										: __( 'present', 'dbvc' ) }{ ' ' }
									· { e.origin || '—' } ·{ ' ' }
									<span
										title={ absoluteTime( e.received_at ) }
									>
										{ relative( e.received_at ) }
									</span>{ ' ' }
									·{ ' ' }
									<span className="subtle">
										{ e.routing_state }
									</span>
								</dd>
							</Fragment>
						) ) }
					</dl>
				) }
			</div>
			<div className="dbvc-ce-drawer__foot">
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ onClose }
				>
					{ __( 'Close', 'dbvc' ) }
				</button>
			</div>
		</aside>
	);
}

/**
 * Hub Compare: pair picker, coverage banner, state chips as filters, rows with
 * baseline / link actions and the object drawer.
 *
 * @param {Object}   props
 * @param {Array}    props.environments     Registry rows (for the pickers).
 * @param {Object}   props.preset           { source } chosen from the Environments table, if any.
 * @param {Function} props.notify
 * @param {Function} props.onChanged
 * @param {Function} props.onCreatedRelease Open Releases with the new release selected.
 */
function Compare( {
	environments,
	preset,
	notify,
	onChanged,
	onCreatedRelease,
} ) {
	const enabled = useMemo(
		() => ( environments || [] ).filter( ( e ) => e.status !== 'revoked' ),
		[ environments ]
	);
	const [ source, setSource ] = useState( preset?.source || '' );
	const [ target, setTarget ] = useState( '' );
	const [ domain, setDomain ] = useState( '' );
	const [ result, setResult ] = useState( null );
	const [ loading, setLoading ] = useState( false );
	const [ filter, setFilter ] = useState( '' );
	const [ busy, setBusy ] = useState( '' );
	const [ linking, setLinking ] = useState( null ); // { key, target_uid }
	const [ overriding, setOverriding ] = useState( null ); // { key } lock rationale form
	const [ drawer, setDrawer ] = useState( null );
	const [ selection, setSelection ] = useState( {} ); // key → { domain, instance_uid }
	const [ releaseNote, setReleaseNote ] = useState( '' );
	const [ creating, setCreating ] = useState( false );

	const targets = useMemo( () => {
		const src = enabled.find( ( e ) => e.environment_id === source );
		return enabled.filter(
			( e ) =>
				e.environment_id !== source &&
				( ! src || e.client_id === src.client_id )
		);
	}, [ enabled, source ] );

	useEffect( () => {
		if (
			targets.length &&
			! targets.some( ( t ) => t.environment_id === target )
		) {
			setTarget( targets[ 0 ].environment_id );
		}
	}, [ targets, target ] );

	const compare = useCallback( async () => {
		if ( ! source || ! target ) {
			return;
		}
		setLoading( true );
		try {
			const data = await apiFetch( {
				path: `agency/compare?source=${ encodeURIComponent(
					source
				) }&target=${ encodeURIComponent( target ) }${
					domain ? `&domain=${ encodeURIComponent( domain ) }` : ''
				}`,
			} );
			setResult( data );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setSelection( {} );
		setLoading( false );
	}, [ source, target, domain, notify ] );

	const closeDrawer = useCallback( () => setDrawer( null ), [] );

	const rows = useMemo( () => {
		if ( ! result ) {
			return [];
		}
		return filter
			? result.rows.filter( ( r ) => r.state === filter )
			: result.rows;
	}, [ result, filter ] );

	const createRelease = async () => {
		const items = Object.values( selection )
			.map( ( o ) => `${ o.domain }:${ o.instance_uid }` )
			.join( ',' );
		if ( ! items ) {
			return;
		}
		setCreating( true );
		try {
			const res = await apiFetch( {
				path: 'agency/release-create',
				method: 'POST',
				data: { source, items, note: releaseNote.trim() },
			} );
			notify(
				'success',
				sprintf(
					/* translators: %s: release uid */
					__( 'Release %s created.', 'dbvc' ),
					res.release?.release_uid || ''
				)
			);
			setSelection( {} );
			setReleaseNote( '' );
			if ( res.release?.release_uid ) {
				onCreatedRelease( res.release.release_uid );
			}
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setCreating( false );
	};

	const act = async ( key, path, data, success ) => {
		setBusy( key );
		try {
			const res = await apiFetch( { path, method: 'POST', data } );
			notify( 'success', success( res ) );
			setLinking( null );
			await compare();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const confirmBaseline = ( row, acceptAbsent ) =>
		act(
			`baseline:${ row.source_instance_uid }`,
			'agency/baseline-confirm',
			{
				source,
				target,
				domain: row.domain,
				instance: row.source_instance_uid,
				'accept-absent': acceptAbsent,
			},
			( res ) =>
				sprintf(
					/* translators: 1: confirmed count, 2: skipped count */
					__( 'Baseline: %1$d confirmed · %2$d skipped.', 'dbvc' ),
					res.confirmed,
					res.skipped
				)
		);

	const canConfirm = ( row ) =>
		row.complete === 'yes' &&
		row.fresh === 'yes' &&
		( row.state === 'converged' ||
			( row.state === 'baseline_required' &&
				row.source_hash &&
				row.source_hash === row.target_hash ) );
	const canAcceptAbsent = ( row ) =>
		row.complete === 'yes' &&
		row.fresh === 'yes' &&
		row.state === 'baseline_required' &&
		( row.source_exists === 'no' ) !== ( row.target_exists === 'no' ) &&
		( row.source_exists === 'no' || row.target_exists === 'no' );

	const coverageText = ( side ) =>
		Object.entries( side?.coverage || {} )
			.map(
				( [ d, complete ] ) =>
					`${ d } ${
						complete
							? __( 'complete', 'dbvc' )
							: __( 'incomplete', 'dbvc' )
					}`
			)
			.join( ' · ' ) || __( 'no coverage reported', 'dbvc' );

	return (
		<div className="dbvc-tools-panel">
			<div className="dbvc-ce-panel__head">
				<h2>{ __( 'Compare', 'dbvc' ) }</h2>
				{ result && (
					<span className="dbvc-ce-asof">
						{ sprintf(
							/* translators: %s: comparison time */
							__( 'compared %s', 'dbvc' ),
							relative( result.compared_at )
						) }
					</span>
				) }
			</div>
			<div className="dbvc-ce-pair">
				<div className="dbvc-ce-field">
					<label htmlFor="dbvc-ce-cmp-source">
						{ __( 'Source', 'dbvc' ) }
					</label>
					<select
						id="dbvc-ce-cmp-source"
						value={ source }
						onChange={ ( e ) => setSource( e.target.value ) }
					>
						<option value="">{ __( '— choose —', 'dbvc' ) }</option>
						{ enabled.map( ( e ) => (
							<option
								key={ e.environment_id }
								value={ e.environment_id }
							>
								{ e.environment_id }
								{ e.label ? ` · ${ e.label }` : '' } (
								{ e.client_id })
							</option>
						) ) }
					</select>
				</div>
				<div className="dbvc-ce-field">
					<label htmlFor="dbvc-ce-cmp-target">
						{ __( 'Target', 'dbvc' ) }
					</label>
					<select
						id="dbvc-ce-cmp-target"
						value={ target }
						onChange={ ( e ) => setTarget( e.target.value ) }
						disabled={ ! source }
					>
						{ targets.length === 0 && (
							<option value="">
								{ __(
									'no other environment for this client',
									'dbvc'
								) }
							</option>
						) }
						{ targets.map( ( e ) => (
							<option
								key={ e.environment_id }
								value={ e.environment_id }
							>
								{ e.environment_id }
								{ e.label ? ` · ${ e.label }` : '' }
							</option>
						) ) }
					</select>
				</div>
				<div className="dbvc-ce-field">
					<label htmlFor="dbvc-ce-cmp-domain">
						{ __( 'Domain', 'dbvc' ) }
					</label>
					<select
						id="dbvc-ce-cmp-domain"
						value={ domain }
						onChange={ ( e ) => setDomain( e.target.value ) }
					>
						<option value="">
							{ __( 'all domains', 'dbvc' ) }
						</option>
						{ DOMAINS.map( ( d ) => (
							<option key={ d } value={ d }>
								{ d }
							</option>
						) ) }
					</select>
				</div>
				<button
					type="button"
					className="btn btn--primary"
					disabled={ ! source || ! target || loading }
					onClick={ compare }
				>
					{ loading
						? __( 'Comparing…', 'dbvc' )
						: __( 'Compare', 'dbvc' ) }
				</button>
			</div>
			{ ! result && ! loading && (
				<p className="dbvc-ce-empty">
					{ __(
						'Pick a source and a target of the same client. Classification is hash-level and read-only; nothing here changes either site.',
						'dbvc'
					) }
				</p>
			) }
			{ result && (
				<>
					<div className="dbvc-ce-coverage">
						<span>
							<code>{ result.source.environment_id }</code>{ ' ' }
							{ result.source.fresh ? (
								<span>{ __( 'fresh', 'dbvc' ) }</span>
							) : (
								<Badge state="stale" />
							) }{ ' ' }
							· { coverageText( result.source ) }
						</span>
						<span>
							<code>{ result.target.environment_id }</code>{ ' ' }
							{ result.target.fresh ? (
								<span>{ __( 'fresh', 'dbvc' ) }</span>
							) : (
								<Badge state="stale" />
							) }{ ' ' }
							· { coverageText( result.target ) }
						</span>
						<span>
							{ sprintf(
								/* translators: 1: baseline count, 2: link count */
								__( '%1$d baselines · %2$d links', 'dbvc' ),
								result.baselines,
								result.links
							) }
						</span>
					</div>
					<div
						className="dbvc-ce-chips"
						role="group"
						aria-label={ __( 'Filter by state', 'dbvc' ) }
					>
						{ COMPARE_STATES.map( ( state ) => (
							<button
								key={ state }
								type="button"
								className={ `dbvc-status-badge${
									state === 'unknown' ? ' is-uncertain' : ''
								}` }
								aria-pressed={ filter === state }
								onClick={ () =>
									setFilter( filter === state ? '' : state )
								}
							>
								<span className="n">
									{ result.counts?.[ state ] ?? 0 }
								</span>{ ' ' }
								{ state.replace( /_/g, ' ' ) }
							</button>
						) ) }
					</div>
					{ rows.length === 0 ? (
						<p className="dbvc-ce-empty">
							{ __( 'No objects in this state.', 'dbvc' ) }
						</p>
					) : (
						<table className="widefat striped">
							<thead>
								<tr>
									<th>{ __( 'Object', 'dbvc' ) }</th>
									<th>{ __( 'Pairing', 'dbvc' ) }</th>
									<th>{ __( 'State', 'dbvc' ) }</th>
									<th>{ __( 'Source', 'dbvc' ) }</th>
									<th>{ __( 'Target', 'dbvc' ) }</th>
									<th>{ __( 'Baseline', 'dbvc' ) }</th>
									<th>
										<span className="screen-reader-text">
											{ __(
												'Select for release',
												'dbvc'
											) }
										</span>
									</th>
									<th>
										<span className="screen-reader-text">
											{ __( 'Actions', 'dbvc' ) }
										</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{ rows.map( ( row ) => {
									const key = `${ row.domain }|${ row.profile }|${ row.source_instance_uid }`;
									const releasable =
										row.state === 'outgoing' &&
										row.complete === 'yes' &&
										row.fresh === 'yes';
									return (
										<tr key={ key }>
											<td>
												<span className="obj">
													{ row.source_instance_uid }
												</span>
												<code>
													{ row.domain } ·{ ' ' }
													{ row.profile }
												</code>
											</td>
											<td>
												{ row.pairing }
												{ row.pairing === 'link' &&
													row.target_instance_uid && (
														<span
															className="subtle"
															style={ {
																display:
																	'block',
															} }
														>
															→{ ' ' }
															{
																row.target_instance_uid
															}
														</span>
													) }
											</td>
											<td>
												<Badge state={ row.state } />
												{ row.target_override && (
													<span
														style={ {
															display: 'block',
															marginTop: 2,
														} }
													>
														<Badge
															state={
																row.target_override
															}
														>
															{ row.target_override ===
															'needs_rebase_review'
																? __(
																		'Locked · needs review',
																		'dbvc'
																  )
																: __(
																		'Locked · client customization',
																		'dbvc'
																  ) }
														</Badge>
													</span>
												) }
												{ row.reasons && (
													<span
														className="subtle"
														style={ {
															display: 'block',
														} }
													>
														{ row.reasons }
													</span>
												) }
												{ ( row.complete === 'no' ||
													row.fresh === 'no' ) && (
													<span
														className="subtle"
														style={ {
															display: 'block',
														} }
													>
														{ row.complete ===
															'no' &&
															__(
																'incomplete',
																'dbvc'
															) }
														{ row.complete ===
															'no' &&
															row.fresh ===
																'no' &&
															' · ' }
														{ row.fresh === 'no' &&
															__(
																'stale',
																'dbvc'
															) }
													</span>
												) }
											</td>
											<td>
												{ hashCell( row.source_hash ) }
												{ row.source_exists ===
													'no' && (
													<span className="subtle">
														{ ' ' }
														{ __(
															'absent',
															'dbvc'
														) }
													</span>
												) }
											</td>
											<td>
												{ hashCell( row.target_hash ) }
												{ row.target_exists ===
													'no' && (
													<span className="subtle">
														{ ' ' }
														{ __(
															'absent',
															'dbvc'
														) }
													</span>
												) }
												{ row.target_observed ===
													'no' && (
													<span className="subtle">
														{ ' ' }
														{ __(
															'unobserved',
															'dbvc'
														) }
													</span>
												) }
											</td>
											<td>
												{ hashCell(
													row.baseline_hash
												) }
											</td>
											<td>
												{ releasable ? (
													<input
														type="checkbox"
														aria-label={ sprintf(
															/* translators: %s: object instance UID */
															__(
																'Add %s to release',
																'dbvc'
															),
															row.source_instance_uid
														) }
														checked={
															selection[ key ] !==
															undefined
														}
														onChange={ ( e ) =>
															setSelection(
																( sel ) => {
																	const next =
																		{
																			...sel,
																		};
																	if (
																		e.target
																			.checked
																	) {
																		next[
																			key
																		] = {
																			domain: row.domain,
																			instance_uid:
																				row.source_instance_uid,
																		};
																	} else {
																		delete next[
																			key
																		];
																	}
																	return next;
																}
															)
														}
													/>
												) : (
													<span className="subtle">
														—
													</span>
												) }
											</td>
											<td className="dbvc-ce-actions">
												{ linking &&
												linking.key === key ? (
													<div className="dbvc-ce-rowconfirm">
														<label
															className="screen-reader-text"
															htmlFor={ `dbvc-ce-link-${ row.source_instance_uid }` }
														>
															{ __(
																'Target instance UID',
																'dbvc'
															) }
														</label>
														<input
															id={ `dbvc-ce-link-${ row.source_instance_uid }` }
															type="text"
															placeholder={ __(
																'target instance uid',
																'dbvc'
															) }
															value={
																linking.target_uid
															}
															onChange={ ( e ) =>
																setLinking( {
																	...linking,
																	target_uid:
																		e.target
																			.value,
																} )
															}
														/>
														<button
															type="button"
															className="btn btn--small btn--primary"
															disabled={
																busy ===
																	`link:${ key }` ||
																! linking.target_uid.trim()
															}
															onClick={ () =>
																act(
																	`link:${ key }`,
																	'agency/link-instance',
																	{
																		domain: row.domain,
																		source,
																		'source-instance':
																			row.source_instance_uid,
																		target,
																		'target-instance':
																			linking.target_uid.trim(),
																	},
																	() =>
																		__(
																			'Instances linked.',
																			'dbvc'
																		)
																)
															}
														>
															{ __(
																'Link',
																'dbvc'
															) }
														</button>
														<button
															type="button"
															className="btn btn--small btn--ghost"
															onClick={ () =>
																setLinking(
																	null
																)
															}
														>
															{ __(
																'Cancel',
																'dbvc'
															) }
														</button>
													</div>
												) : (
													<>
														<button
															type="button"
															className="btn btn--small btn--ghost"
															onClick={ () =>
																setDrawer( {
																	domain: row.domain,
																	instance_uid:
																		row.source_instance_uid,
																	profile:
																		row.profile,
																	source,
																	target,
																	row,
																} )
															}
														>
															{ __(
																'Details',
																'dbvc'
															) }
														</button>
														{ canConfirm( row ) && (
															<button
																type="button"
																className="btn btn--small"
																disabled={
																	busy ===
																	`baseline:${ row.source_instance_uid }`
																}
																onClick={ () =>
																	confirmBaseline(
																		row,
																		false
																	)
																}
															>
																{ __(
																	'Confirm baseline',
																	'dbvc'
																) }
															</button>
														) }
														{ canAcceptAbsent(
															row
														) && (
															<button
																type="button"
																className="btn btn--small"
																disabled={
																	busy ===
																	`baseline:${ row.source_instance_uid }`
																}
																onClick={ () =>
																	confirmBaseline(
																		row,
																		true
																	)
																}
															>
																{ __(
																	'Accept absent',
																	'dbvc'
																) }
															</button>
														) }
														{ row.pairing ===
															'uid' &&
															row.target_observed ===
																'no' && (
																<button
																	type="button"
																	className="btn btn--small btn--ghost"
																	onClick={ () =>
																		setLinking(
																			{
																				key,
																				target_uid:
																					'',
																			}
																		)
																	}
																>
																	{ __(
																		'Link instance…',
																		'dbvc'
																	) }
																</button>
															) }
														{ ( row.target_override ===
															'approved' ||
															row.target_override ===
																'needs_rebase_review' ) && (
															<button
																type="button"
																className="btn btn--small btn--ghost"
																disabled={
																	busy ===
																	`override:${ key }`
																}
																onClick={ () =>
																	act(
																		`override:${ key }`,
																		'agency/override-detach',
																		{
																			environment:
																				target,
																			domain: row.domain,
																			instance:
																				row.target_instance_uid,
																			definition:
																				row.target_override_definition,
																		},
																		() =>
																			__(
																				'Unlocked — the object rejoins parity.',
																				'dbvc'
																			)
																	)
																}
															>
																{ __(
																	'Unlock',
																	'dbvc'
																) }
															</button>
														) }
														{ ! row.target_override &&
															row.target_exists ===
																'yes' &&
															row.state !==
																'synchronized' &&
															row.state !==
																'unknown' &&
															( overriding &&
															overriding.key ===
																key ? (
																<NoteConfirm
																	id={ `dbvc-ce-lock-${ row.source_instance_uid }` }
																	label={ __(
																		'Why is this client customization allowed?',
																		'dbvc'
																	) }
																	placeholder={ __(
																		'rationale (required)',
																		'dbvc'
																	) }
																	action={ __(
																		'Lock',
																		'dbvc'
																	) }
																	busy={
																		busy ===
																		`override:${ key }`
																	}
																	onConfirm={ async (
																		note
																	) => {
																		await act(
																			`override:${ key }`,
																			'agency/override-approve',
																			{
																				environment:
																					target,
																				domain: row.domain,
																				instance:
																					row.target_instance_uid,
																				rationale:
																					note,
																			},
																			() =>
																				__(
																					'Locked — client customization protected.',
																					'dbvc'
																				)
																		);
																		setOverriding(
																			null
																		);
																	} }
																	onCancel={ () =>
																		setOverriding(
																			null
																		)
																	}
																/>
															) : (
																<button
																	type="button"
																	className="btn btn--small btn--ghost"
																	onClick={ () =>
																		setOverriding(
																			{
																				key,
																			}
																		)
																	}
																>
																	{ __(
																		'Lock…',
																		'dbvc'
																	) }
																</button>
															) ) }
													</>
												) }
											</td>
										</tr>
									);
								} ) }
							</tbody>
						</table>
					) }
					<p className="dbvc-ce-empty" style={ { paddingBottom: 0 } }>
						{ result.note }
					</p>
					{ Object.keys( selection ).length > 0 && (
						<div
							className="dbvc-ce-composer"
							role="region"
							aria-label={ __( 'Release composer', 'dbvc' ) }
						>
							<div>
								<strong>
									{ sprintf(
										/* translators: %d: number of selected objects */
										_n(
											'%d object selected',
											'%d objects selected',
											Object.keys( selection ).length,
											'dbvc'
										),
										Object.keys( selection ).length
									) }
								</strong>{ ' ' }
								<span className="subtle">
									{ sprintf(
										/* translators: %s: source environment id */
										__(
											'from %s · outgoing, complete and fresh',
											'dbvc'
										),
										source
									) }
								</span>
							</div>
							<div className="dbvc-ce__actions">
								<label
									className="screen-reader-text"
									htmlFor="dbvc-ce-release-note"
								>
									{ __( 'Release note', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-release-note"
									type="text"
									placeholder={ __( 'Release note', 'dbvc' ) }
									value={ releaseNote }
									onChange={ ( e ) =>
										setReleaseNote( e.target.value )
									}
								/>
								<button
									type="button"
									className="btn btn--primary"
									disabled={ creating }
									onClick={ createRelease }
								>
									{ __( 'Create release', 'dbvc' ) }
								</button>
							</div>
						</div>
					) }
				</>
			) }
			{ drawer && (
				<ObjectDrawer
					object={ drawer }
					onClose={ closeDrawer }
					notify={ notify }
				/>
			) }
		</div>
	);
}

const DRIFT_STATES = [
	'clean',
	'local_drift',
	'approved_override',
	'override_changed',
	'unknown',
];
const REVIEW_STATES = [ 'observed', 'classified', 'resolved' ];

/**
 * One-line inline form used for row actions that need a note (override
 * rationale, review resolution).
 *
 * @param {Object}   props
 * @param {string}   props.id
 * @param {string}   props.label       Screen-reader label for the input.
 * @param {string}   props.placeholder
 * @param {string}   props.action      Confirm button text.
 * @param {boolean}  props.busy
 * @param {boolean}  props.danger
 * @param {Function} props.onConfirm   Receives the trimmed note.
 * @param {Function} props.onCancel
 */
function NoteConfirm( {
	id,
	label,
	placeholder,
	action,
	busy,
	danger,
	onConfirm,
	onCancel,
} ) {
	const [ note, setNote ] = useState( '' );
	return (
		<div className="dbvc-ce-rowconfirm">
			<label className="screen-reader-text" htmlFor={ id }>
				{ label }
			</label>
			<input
				id={ id }
				type="text"
				maxLength={ 500 }
				placeholder={ placeholder }
				value={ note }
				onChange={ ( e ) => setNote( e.target.value ) }
			/>
			<button
				type="button"
				className={ `btn btn--small ${
					danger ? 'btn--danger' : 'btn--primary'
				}` }
				disabled={ busy || ! note.trim() }
				onClick={ () => onConfirm( note.trim() ) }
			>
				{ action }
			</button>
			<button
				type="button"
				className="btn btn--small btn--ghost"
				onClick={ onCancel }
			>
				{ __( 'Cancel', 'dbvc' ) }
			</button>
		</div>
	);
}

/**
 * Hub Framework: Definitions (publish / set desired), Status (the
 * framework-status report with adopt / override actions and a subscribe
 * form) and Reviews (classify / resolve). Reporting only; nothing here
 * writes to any environment.
 *
 * @param {Object}   props
 * @param {Array}    props.environments Registry rows (for pickers).
 * @param {Function} props.notify
 * @param {Function} props.onChanged
 */
function Framework( { environments, notify, onChanged } ) {
	const [ panel, setPanel ] = useState( 'status' );
	const [ definitions, setDefinitions ] = useState( null );
	const [ status, setStatus ] = useState( null );
	const [ reviews, setReviews ] = useState( null );
	const [ busy, setBusy ] = useState( '' );
	const [ pending, setPending ] = useState( null ); // { key, action }
	const [ driftFilter, setDriftFilter ] = useState( '' );
	const [ reviewFilter, setReviewFilter ] = useState( '' );
	const enabled = useMemo(
		() => ( environments || [] ).filter( ( e ) => e.status !== 'revoked' ),
		[ environments ]
	);

	const [ publish, setPublish ] = useState( {
		definition: '',
		version: '',
		channel: 'stable',
		order: '',
		domain: 'bricks.global_class',
		profile: '',
		mode: 'hash',
		hash: '',
		fromEnvironment: '',
		fromInstance: '',
		fromVersion: '',
		desired: false,
		note: '',
	} );
	const [ subscribe, setSubscribe ] = useState( {
		environment: '',
		domain: 'bricks.global_class',
		instance: '',
		definition: '',
		adoptedVersion: '',
		channel: 'stable',
	} );

	const load = useCallback( async () => {
		try {
			const [ defs, st, rv ] = await Promise.all( [
				apiFetch( { path: 'agency/definitions?limit=200' } ),
				apiFetch( { path: 'agency/framework-status' } ),
				apiFetch( { path: 'agency/reviews?limit=200' } ),
			] );
			setDefinitions( defs.definitions || [] );
			setStatus( st );
			setReviews( rv );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ notify ] );

	useEffect( () => {
		load();
	}, [ load ] );

	const act = async ( key, path, data, success ) => {
		setBusy( key );
		try {
			const res = await apiFetch( { path, method: 'POST', data } );
			notify( 'success', success( res ) );
			setPending( null );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const submitPublish = ( event ) => {
		event.preventDefault();
		const data = {
			definition: publish.definition.trim(),
			version: publish.version.trim(),
			channel: publish.channel.trim() || 'stable',
			domain: publish.domain,
			profile:
				publish.profile.trim() ||
				DOMAIN_PROFILES[ publish.domain ] ||
				'',
			desired: publish.desired,
			note: publish.note.trim(),
		};
		if ( publish.order !== '' ) {
			data.order = Number( publish.order );
		}
		if ( publish.mode === 'hash' ) {
			data.hash = publish.hash.trim();
		} else if ( publish.mode === 'environment' ) {
			data[ 'from-environment' ] = publish.fromEnvironment;
			data[ 'from-instance' ] = publish.fromInstance.trim();
		} else {
			data[ 'from-version' ] = publish.fromVersion.trim();
		}
		act( 'publish', 'agency/definition-publish', data, ( res ) =>
			sprintf(
				/* translators: 1: definition uid, 2: version */
				__( 'Published %1$s %2$s.', 'dbvc' ),
				res.definition_uid || data.definition,
				res.version || data.version
			)
		).then( () =>
			setPublish( {
				...publish,
				version: '',
				hash: '',
				fromInstance: '',
				fromVersion: '',
				note: '',
				desired: false,
			} )
		);
	};

	const submitSubscribe = ( event ) => {
		event.preventDefault();
		act(
			'subscribe',
			'agency/subscribe-framework',
			{
				environment: subscribe.environment,
				domain: subscribe.domain,
				instance: subscribe.instance.trim(),
				definition: subscribe.definition.trim(),
				'adopted-version': subscribe.adoptedVersion.trim(),
				channel: subscribe.channel.trim() || 'stable',
			},
			() => __( 'Framework subscription recorded.', 'dbvc' )
		).then( () =>
			setSubscribe( { ...subscribe, instance: '', adoptedVersion: '' } )
		);
	};

	const definitionGroups = useMemo( () => {
		const groups = {};
		( definitions || [] ).forEach( ( d ) => {
			const key = `${ d.agency_id }|${ d.definition_uid }`;
			groups[ key ] = groups[ key ] || {
				agency_id: d.agency_id,
				definition_uid: d.definition_uid,
				versions: [],
			};
			groups[ key ].versions.push( d );
		} );
		return Object.values( groups ).map( ( g ) => ( {
			...g,
			versions: g.versions.sort(
				( a, b ) =>
					a.channel.localeCompare( b.channel ) || a.order - b.order
			),
		} ) );
	}, [ definitions ] );

	const statusRows = useMemo( () => {
		const rows = status?.rows || [];
		return driftFilter
			? rows.filter( ( r ) => r.drift === driftFilter )
			: rows;
	}, [ status, driftFilter ] );

	const reviewRows = useMemo( () => {
		const rows = reviews?.reviews || [];
		return reviewFilter
			? rows.filter( ( r ) => r.state === reviewFilter )
			: rows;
	}, [ reviews, reviewFilter ] );

	const panels = [
		{ key: 'status', label: __( 'Status', 'dbvc' ) },
		{ key: 'definitions', label: __( 'Definitions', 'dbvc' ) },
		{ key: 'reviews', label: __( 'Reviews', 'dbvc' ) },
	];

	const statusActions = ( row ) => {
		const key = `${ row.subscription_id }`;
		const identity = {
			environment: row.environment_id,
			domain: row.domain,
			instance: row.instance_uid,
			definition: row.definition_uid,
		};
		if ( pending && pending.key === key && pending.action === 'override' ) {
			return (
				<NoteConfirm
					id={ `dbvc-ce-override-${ key }` }
					label={ __( 'Override rationale', 'dbvc' ) }
					placeholder={ __( 'rationale (required)', 'dbvc' ) }
					action={ __( 'Approve override', 'dbvc' ) }
					busy={ busy === `override:${ key }` }
					onConfirm={ ( rationale ) =>
						act(
							`override:${ key }`,
							'agency/override-approve',
							{ ...identity, rationale },
							( res ) =>
								sprintf(
									/* translators: %s: override state */
									__( 'Override recorded (%s).', 'dbvc' ),
									res.state || 'approved'
								)
						)
					}
					onCancel={ () => setPending( null ) }
				/>
			);
		}
		const hasOverride =
			row.override_state === 'approved' ||
			row.override_state === 'needs_rebase_review';
		return (
			<>
				{ row.desired_version &&
					row.desired_version !== row.adopted_version && (
						<button
							type="button"
							className="btn btn--small"
							disabled={ busy === `adopt:${ key }` }
							onClick={ () =>
								act(
									`adopt:${ key }`,
									'agency/adopt-version',
									{
										id: row.subscription_id,
										version: row.desired_version,
									},
									( res ) =>
										sprintf(
											/* translators: %s: adopted version */
											__( 'Adopted version %s.', 'dbvc' ),
											res.adopted_version
										)
								)
							}
						>
							{ sprintf(
								/* translators: %s: desired version */
								__( 'Adopt %s', 'dbvc' ),
								row.desired_version
							) }
						</button>
					) }
				{ ( row.drift === 'local_drift' ||
					row.drift === 'override_changed' ) && (
					<button
						type="button"
						className="btn btn--small btn--ghost"
						onClick={ () =>
							setPending( { key, action: 'override' } )
						}
					>
						{ __( 'Approve override…', 'dbvc' ) }
					</button>
				) }
				{ hasOverride && (
					<button
						type="button"
						className="btn btn--small btn--ghost"
						disabled={ busy === `detach:${ key }` }
						onClick={ () =>
							act(
								`detach:${ key }`,
								'agency/override-detach',
								identity,
								() => __( 'Override detached.', 'dbvc' )
							)
						}
					>
						{ __( 'Detach override', 'dbvc' ) }
					</button>
				) }
			</>
		);
	};

	const reviewActions = ( row ) => {
		const key = `${ row.review_item_id }`;
		if ( row.state === 'resolved' ) {
			return <span className="subtle">{ row.resolution }</span>;
		}
		if ( pending && pending.key === key && pending.action === 'resolve' ) {
			return (
				<NoteConfirm
					id={ `dbvc-ce-resolve-${ key }` }
					label={ __( 'Resolution note', 'dbvc' ) }
					placeholder={ __( 'note (required)', 'dbvc' ) }
					action={ __( 'Resolve', 'dbvc' ) }
					busy={ busy === `resolve:${ key }` }
					onConfirm={ ( note ) =>
						act(
							`resolve:${ key }`,
							'agency/review-resolve',
							{ id: row.review_item_id, note },
							() =>
								sprintf(
									/* translators: %d: review item id */
									__( 'Review item #%d resolved.', 'dbvc' ),
									row.review_item_id
								)
						)
					}
					onCancel={ () => setPending( null ) }
				/>
			);
		}
		return (
			<button
				type="button"
				className="btn btn--small btn--ghost"
				onClick={ () => setPending( { key, action: 'resolve' } ) }
			>
				{ __( 'Resolve…', 'dbvc' ) }
			</button>
		);
	};

	return (
		<div className="dbvc-tools-panel">
			<div className="dbvc-ce-panel__head">
				<h2>{ __( 'Framework', 'dbvc' ) }</h2>
				<span className="dbvc-ce-asof">
					{ __(
						'reporting only · version distance by studio-supplied order, never by label',
						'dbvc'
					) }
				</span>
			</div>
			<nav
				className="dbvc-section-nav"
				aria-label={ __( 'Framework panels', 'dbvc' ) }
				style={ { marginBottom: 12 } }
			>
				{ panels.map( ( p ) => (
					<button
						key={ p.key }
						type="button"
						aria-current={ panel === p.key ? 'page' : undefined }
						onClick={ () => setPanel( p.key ) }
					>
						{ p.label }
					</button>
				) ) }
			</nav>

			{ panel === 'status' && (
				<>
					{ ! status && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ status && (
						<>
							<div
								className="dbvc-ce-chips"
								role="group"
								aria-label={ __( 'Filter by drift', 'dbvc' ) }
							>
								{ DRIFT_STATES.map( ( state ) => (
									<button
										key={ state }
										type="button"
										className={ `dbvc-status-badge${
											state === 'unknown'
												? ' is-uncertain'
												: ''
										}` }
										aria-pressed={ driftFilter === state }
										onClick={ () =>
											setDriftFilter(
												driftFilter === state
													? ''
													: state
											)
										}
									>
										<span className="n">
											{ status.counts?.drift?.[ state ] ??
												0 }
										</span>{ ' ' }
										{ state.replace( /_/g, ' ' ) }
									</button>
								) ) }
								{ status.counts?.rebase_review > 0 && (
									<span className="dbvc-status-badge">
										<span className="n">
											{ status.counts.rebase_review }
										</span>{ ' ' }
										{ __( 'needs rebase review', 'dbvc' ) }
									</span>
								) }
							</div>
							{ statusRows.length === 0 ? (
								<p className="dbvc-ce-empty">
									{ ( status.rows || [] ).length === 0
										? __(
												'No enabled framework subscriptions yet. Subscribe an environment object to a definition below.',
												'dbvc'
										  )
										: __(
												'No rows in this drift state.',
												'dbvc'
										  ) }
								</p>
							) : (
								<table className="widefat striped">
									<thead>
										<tr>
											<th>
												{ __( 'Environment', 'dbvc' ) }
											</th>
											<th>
												{ __( 'Instance', 'dbvc' ) }
											</th>
											<th>
												{ __( 'Definition', 'dbvc' ) }
											</th>
											<th>{ __( 'Adopted', 'dbvc' ) }</th>
											<th>{ __( 'Desired', 'dbvc' ) }</th>
											<th>{ __( 'Drift', 'dbvc' ) }</th>
											<th>{ __( 'Version', 'dbvc' ) }</th>
											<th>
												{ __( 'Override', 'dbvc' ) }
											</th>
											<th>
												<span className="screen-reader-text">
													{ __( 'Actions', 'dbvc' ) }
												</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{ statusRows.map( ( row ) => (
											<tr key={ row.subscription_id }>
												<td>
													<code>
														{ row.environment_id }
													</code>
												</td>
												<td>
													<span className="obj">
														{ row.instance_uid }
													</span>
													<code>
														{ row.domain } ·{ ' ' }
														{ hashCell(
															row.actual_hash
														) }
													</code>
												</td>
												<td>
													<code>
														{ row.definition_uid }
													</code>{ ' ' }
													<span className="subtle">
														{ row.channel }
													</span>
												</td>
												<td>
													{ row.adopted_version || (
														<span className="subtle">
															—
														</span>
													) }
												</td>
												<td>
													{ row.desired_version || (
														<span className="subtle">
															—
														</span>
													) }
												</td>
												<td>
													<Badge
														state={ row.drift }
													/>
													{ row.reasons && (
														<span
															className="subtle"
															style={ {
																display:
																	'block',
															} }
														>
															{ row.reasons }
														</span>
													) }
												</td>
												<td>
													<Badge
														state={ row.version }
													/>
												</td>
												<td>
													{ row.override_state ? (
														<Badge
															state={
																row.override_state
															}
														/>
													) : (
														<span className="subtle">
															{ __(
																'none',
																'dbvc'
															) }
														</span>
													) }
												</td>
												<td className="dbvc-ce-actions">
													{ statusActions( row ) }
												</td>
											</tr>
										) ) }
									</tbody>
								</table>
							) }
							<p
								className="dbvc-ce-empty"
								style={ { paddingBottom: 0 } }
							>
								{ status.note }
							</p>
						</>
					) }
					<div
						className="dbvc-tools-panel"
						style={ { marginTop: 12 } }
					>
						<div className="dbvc-ce-panel__head">
							<h2>
								{ __(
									'Subscribe an object to a definition',
									'dbvc'
								) }
							</h2>
						</div>
						<form
							className="dbvc-ce-pair"
							onSubmit={ submitSubscribe }
						>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-env">
									{ __( 'Environment', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-fw-env"
									required
									value={ subscribe.environment }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											environment: e.target.value,
										} )
									}
								>
									<option value="">
										{ __( '— choose —', 'dbvc' ) }
									</option>
									{ enabled.map( ( e ) => (
										<option
											key={ e.environment_id }
											value={ e.environment_id }
										>
											{ e.environment_id }
										</option>
									) ) }
								</select>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-domain">
									{ __( 'Domain', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-fw-domain"
									value={ subscribe.domain }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											domain: e.target.value,
										} )
									}
								>
									{ DOMAINS.map( ( d ) => (
										<option key={ d } value={ d }>
											{ d }
										</option>
									) ) }
								</select>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-instance">
									{ __( 'Instance UID', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-fw-instance"
									type="text"
									required
									value={ subscribe.instance }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											instance: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-definition">
									{ __( 'Definition', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-fw-definition"
									type="text"
									required
									pattern="[A-Za-z0-9._:-]{1,128}"
									value={ subscribe.definition }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											definition: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-adopted">
									{ __( 'Adopted version', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-fw-adopted"
									type="text"
									placeholder={ __( 'optional', 'dbvc' ) }
									value={ subscribe.adoptedVersion }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											adoptedVersion: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-fw-channel">
									{ __( 'Channel', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-fw-channel"
									type="text"
									value={ subscribe.channel }
									onChange={ ( e ) =>
										setSubscribe( {
											...subscribe,
											channel: e.target.value,
										} )
									}
								/>
							</div>
							<button
								type="submit"
								className="btn btn--primary"
								aria-busy={ busy === 'subscribe' }
							>
								{ __( 'Subscribe', 'dbvc' ) }
							</button>
						</form>
					</div>
				</>
			) }

			{ panel === 'definitions' && (
				<div className="dbvc-ce-grid">
					<div>
						{ ! definitions && (
							<p className="dbvc-ce-loading">
								{ __( 'Loading…', 'dbvc' ) }
							</p>
						) }
						{ definitions && definitionGroups.length === 0 && (
							<p className="dbvc-ce-empty">
								{ __(
									'No definitions published yet.',
									'dbvc'
								) }
							</p>
						) }
						{ definitionGroups.map( ( group ) => (
							<div
								key={ `${ group.agency_id }|${ group.definition_uid }` }
								style={ { marginBottom: 16 } }
							>
								<h3
									style={ {
										margin: '0 0 6px',
										fontSize: 13,
									} }
								>
									<code>{ group.definition_uid }</code>{ ' ' }
									<span className="subtle">
										{ group.agency_id }
									</span>
								</h3>
								<table className="widefat striped">
									<thead>
										<tr>
											<th>{ __( 'Channel', 'dbvc' ) }</th>
											<th>{ __( 'Version', 'dbvc' ) }</th>
											<th className="num">
												{ __( 'Order', 'dbvc' ) }
											</th>
											<th>{ __( 'Hash', 'dbvc' ) }</th>
											<th>
												{ __(
													'Domain · profile',
													'dbvc'
												) }
											</th>
											<th>{ __( 'Source', 'dbvc' ) }</th>
											<th>
												{ __( 'Published', 'dbvc' ) }
											</th>
											<th>
												<span className="screen-reader-text">
													{ __( 'Actions', 'dbvc' ) }
												</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{ group.versions.map( ( v ) => {
											const key = `${ group.definition_uid }|${ v.channel }|${ v.version }`;
											return (
												<tr key={ key }>
													<td>{ v.channel }</td>
													<td>
														<strong>
															{ v.version }
														</strong>{ ' ' }
														{ v.desired ===
															'yes' && (
															<Badge state="selected">
																{ __(
																	'desired',
																	'dbvc'
																) }
															</Badge>
														) }
													</td>
													<td className="num">
														{ v.order }
													</td>
													<td>
														{ hashCell( v.hash ) }
													</td>
													<td>
														<code>
															{ v.domain } ·{ ' ' }
															{ v.profile }
														</code>
													</td>
													<td>
														{ v.source ? (
															<code>
																{ v.source }
															</code>
														) : (
															<span className="subtle">
																{ __(
																	'hash',
																	'dbvc'
																) }
															</span>
														) }
													</td>
													<td>
														<span
															title={ absoluteTime(
																v.published_at
															) }
														>
															{ relative(
																v.published_at
															) }
														</span>
														{ v.note && (
															<span
																className="subtle"
																style={ {
																	display:
																		'block',
																} }
															>
																{ v.note }
															</span>
														) }
													</td>
													<td className="dbvc-ce-actions">
														{ v.desired !==
															'yes' && (
															<button
																type="button"
																className="btn btn--small"
																disabled={
																	busy ===
																	`desire:${ key }`
																}
																onClick={ () =>
																	act(
																		`desire:${ key }`,
																		'agency/definition-desire',
																		{
																			agency: group.agency_id,
																			definition:
																				group.definition_uid,
																			version:
																				v.version,
																		},
																		(
																			res
																		) =>
																			sprintf(
																				/* translators: 1: definition uid, 2: version, 3: rebase review count */
																				__(
																					'%1$s now desires %2$s (%3$d overrides need rebase review).',
																					'dbvc'
																				),
																				res.definition_uid,
																				res.version,
																				res.rebase_reviews ||
																					0
																			)
																	)
																}
															>
																{ __(
																	'Set desired',
																	'dbvc'
																) }
															</button>
														) }
													</td>
												</tr>
											);
										} ) }
									</tbody>
								</table>
							</div>
						) ) }
					</div>
					<div className="dbvc-tools-panel">
						<div className="dbvc-ce-panel__head">
							<h2>{ __( 'Publish a version', 'dbvc' ) }</h2>
						</div>
						<form
							className="dbvc-ce-inv-form"
							onSubmit={ submitPublish }
						>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-pub-definition">
									{ __( 'Definition', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-pub-definition"
									type="text"
									required
									pattern="[A-Za-z0-9._:-]{1,128}"
									value={ publish.definition }
									onChange={ ( e ) =>
										setPublish( {
											...publish,
											definition: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-pair">
								<div
									className="dbvc-ce-field"
									style={ { minWidth: 0, flex: 1 } }
								>
									<label htmlFor="dbvc-ce-pub-version">
										{ __( 'Version', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-pub-version"
										type="text"
										required
										value={ publish.version }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												version: e.target.value,
											} )
										}
									/>
								</div>
								<div
									className="dbvc-ce-field"
									style={ { minWidth: 0, flex: 1 } }
								>
									<label htmlFor="dbvc-ce-pub-channel">
										{ __( 'Channel', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-pub-channel"
										type="text"
										value={ publish.channel }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												channel: e.target.value,
											} )
										}
									/>
								</div>
								<div
									className="dbvc-ce-field"
									style={ { minWidth: 0, width: 90 } }
								>
									<label htmlFor="dbvc-ce-pub-order">
										{ __( 'Order', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-pub-order"
										type="number"
										min={ 1 }
										required
										value={ publish.order }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												order: e.target.value,
											} )
										}
									/>
								</div>
							</div>
							<div className="dbvc-ce-pair">
								<div
									className="dbvc-ce-field"
									style={ { minWidth: 0, flex: 1 } }
								>
									<label htmlFor="dbvc-ce-pub-domain">
										{ __( 'Domain', 'dbvc' ) }
									</label>
									<select
										id="dbvc-ce-pub-domain"
										value={ publish.domain }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												domain: e.target.value,
											} )
										}
									>
										{ DOMAINS.map( ( d ) => (
											<option key={ d } value={ d }>
												{ d }
											</option>
										) ) }
									</select>
								</div>
								<div
									className="dbvc-ce-field"
									style={ { minWidth: 0, flex: 1 } }
								>
									<label htmlFor="dbvc-ce-pub-profile">
										{ __( 'Profile', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-pub-profile"
										type="text"
										placeholder={
											DOMAIN_PROFILES[ publish.domain ] ||
											''
										}
										value={ publish.profile }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												profile: e.target.value,
											} )
										}
									/>
								</div>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-pub-mode">
									{ __( 'Body', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-pub-mode"
									value={ publish.mode }
									onChange={ ( e ) =>
										setPublish( {
											...publish,
											mode: e.target.value,
										} )
									}
								>
									<option value="hash">
										{ __( 'Hash (64 hex)', 'dbvc' ) }
									</option>
									<option value="environment">
										{ __(
											'From an environment object',
											'dbvc'
										) }
									</option>
									<option value="version">
										{ __( 'Copy from a version', 'dbvc' ) }
									</option>
								</select>
							</div>
							{ publish.mode === 'hash' && (
								<div className="dbvc-ce-field">
									<label htmlFor="dbvc-ce-pub-hash">
										{ __( 'Hash', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-pub-hash"
										type="text"
										required
										pattern="[a-f0-9]{64}"
										value={ publish.hash }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												hash: e.target.value,
											} )
										}
									/>
								</div>
							) }
							{ publish.mode === 'environment' && (
								<div className="dbvc-ce-pair">
									<div
										className="dbvc-ce-field"
										style={ { minWidth: 0, flex: 1 } }
									>
										<label htmlFor="dbvc-ce-pub-from-env">
											{ __( 'Environment', 'dbvc' ) }
										</label>
										<select
											id="dbvc-ce-pub-from-env"
											required
											value={ publish.fromEnvironment }
											onChange={ ( e ) =>
												setPublish( {
													...publish,
													fromEnvironment:
														e.target.value,
												} )
											}
										>
											<option value="">
												{ __( '— choose —', 'dbvc' ) }
											</option>
											{ enabled.map( ( e ) => (
												<option
													key={ e.environment_id }
													value={ e.environment_id }
												>
													{ e.environment_id }
												</option>
											) ) }
										</select>
									</div>
									<div
										className="dbvc-ce-field"
										style={ { minWidth: 0, flex: 2 } }
									>
										<label htmlFor="dbvc-ce-pub-from-instance">
											{ __( 'Instance UID', 'dbvc' ) }
										</label>
										<input
											id="dbvc-ce-pub-from-instance"
											type="text"
											required
											value={ publish.fromInstance }
											onChange={ ( e ) =>
												setPublish( {
													...publish,
													fromInstance:
														e.target.value,
												} )
											}
										/>
									</div>
								</div>
							) }
							{ publish.mode === 'version' && (
								<div className="dbvc-ce-field">
									<label htmlFor="dbvc-ce-pub-from-version">
										{ __(
											'Copy hash from version',
											'dbvc'
										) }
									</label>
									<input
										id="dbvc-ce-pub-from-version"
										type="text"
										required
										value={ publish.fromVersion }
										onChange={ ( e ) =>
											setPublish( {
												...publish,
												fromVersion: e.target.value,
											} )
										}
									/>
								</div>
							) }
							<label
								className="dbvc-ce-check"
								htmlFor="dbvc-ce-pub-desired"
							>
								<input
									id="dbvc-ce-pub-desired"
									type="checkbox"
									checked={ publish.desired }
									onChange={ ( e ) =>
										setPublish( {
											...publish,
											desired: e.target.checked,
										} )
									}
								/>
								<span>
									{ __(
										'Mark as the desired version for its channel',
										'dbvc'
									) }
								</span>
							</label>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-pub-note">
									{ __( 'Note', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-pub-note"
									type="text"
									maxLength={ 500 }
									value={ publish.note }
									onChange={ ( e ) =>
										setPublish( {
											...publish,
											note: e.target.value,
										} )
									}
								/>
							</div>
							<button
								type="submit"
								className="btn btn--primary"
								aria-busy={ busy === 'publish' }
							>
								{ __( 'Publish', 'dbvc' ) }
							</button>
						</form>
					</div>
				</div>
			) }

			{ panel === 'reviews' && (
				<>
					<div
						className="dbvc-ce-pair"
						style={ { justifyContent: 'space-between' } }
					>
						<div
							className="dbvc-ce-chips"
							role="group"
							aria-label={ __( 'Filter by state', 'dbvc' ) }
							style={ { margin: 0 } }
						>
							{ REVIEW_STATES.map( ( state ) => (
								<button
									key={ state }
									type="button"
									className="dbvc-status-badge"
									aria-pressed={ reviewFilter === state }
									onClick={ () =>
										setReviewFilter(
											reviewFilter === state ? '' : state
										)
									}
								>
									<span className="n">
										{ reviews?.counts?.[ state ] ?? 0 }
									</span>{ ' ' }
									{ state }
								</button>
							) ) }
						</div>
						<button
							type="button"
							className="btn"
							disabled={ busy === 'classify' }
							onClick={ () =>
								act(
									'classify',
									'agency/review-classify',
									{},
									( res ) =>
										sprintf(
											/* translators: 1: examined count, 2: classified count, 3: resolved count */
											__(
												'Classified: %1$d examined · %2$d classified · %3$d resolved automatically.',
												'dbvc'
											),
											res.examined ?? 0,
											res.classified ?? 0,
											res.resolved ?? 0
										)
								)
							}
						>
							{ __( 'Classify now', 'dbvc' ) }
						</button>
					</div>
					{ ! reviews && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ reviews && reviewRows.length === 0 && (
						<p className="dbvc-ce-empty">
							{ ( reviews.reviews || [] ).length === 0
								? __(
										'No review items. Framework routing creates one per observed change on a subscribed object.',
										'dbvc'
								  )
								: __( 'No items in this state.', 'dbvc' ) }
						</p>
					) }
					{ reviews && reviewRows.length > 0 && (
						<table className="widefat striped">
							<thead>
								<tr>
									<th>{ __( 'Id', 'dbvc' ) }</th>
									<th>{ __( 'Environment', 'dbvc' ) }</th>
									<th>{ __( 'Instance', 'dbvc' ) }</th>
									<th>{ __( 'Definition', 'dbvc' ) }</th>
									<th>{ __( 'State', 'dbvc' ) }</th>
									<th>{ __( 'Drift · version', 'dbvc' ) }</th>
									<th>{ __( 'Seen', 'dbvc' ) }</th>
									<th>
										<span className="screen-reader-text">
											{ __( 'Actions', 'dbvc' ) }
										</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{ reviewRows.map( ( row ) => (
									<tr key={ row.review_item_id }>
										<td>{ row.review_item_id }</td>
										<td>
											<code>{ row.environment_id }</code>
										</td>
										<td>
											<span className="obj">
												{ row.instance_uid }
											</span>
											<code>
												{ row.domain } · #
												{ row.event_sequence }
											</code>
										</td>
										<td>
											<code>{ row.definition_uid }</code>
										</td>
										<td>
											<Badge state={ row.state } />
											{ row.note && (
												<span
													className="subtle"
													style={ {
														display: 'block',
													} }
												>
													{ row.note }
												</span>
											) }
										</td>
										<td>
											{ row.drift ? (
												<Badge state={ row.drift } />
											) : (
												<span className="subtle">
													—
												</span>
											) }{ ' ' }
											{ row.version && (
												<Badge state={ row.version } />
											) }
										</td>
										<td>
											<span
												title={ absoluteTime(
													row.created_at
												) }
											>
												{ relative( row.created_at ) }
											</span>
										</td>
										<td className="dbvc-ce-actions">
											{ reviewActions( row ) }
										</td>
									</tr>
								) ) }
							</tbody>
						</table>
					) }
				</>
			) }
		</div>
	);
}

/**
 * Manifest payload state ("received" / "mismatch (reason)" / "requested (...)")
 * to a badge tone.
 *
 * @param {string} payload The item's payload_state string.
 * @return {string} Tone key.
 */
function payloadTone( payload ) {
	if ( payload.startsWith( 'received' ) ) {
		return 'received';
	}
	if ( payload.startsWith( 'mismatch' ) ) {
		return 'mismatch';
	}
	return 'requested';
}

const STEPPER = [
	{ key: 'manifest', label: __( 'Manifest', 'dbvc' ) },
	{ key: 'prepare', label: __( 'Prepare', 'dbvc' ) },
	{ key: 'approve', label: __( 'Approve', 'dbvc' ) },
	{ key: 'execute', label: __( 'Execute', 'dbvc' ) },
];

function countdown( iso ) {
	if ( ! iso ) {
		return '';
	}
	const then = new Date(
		iso.includes( 'T' ) ? iso : iso.replace( ' ', 'T' ) + 'Z'
	).getTime();
	if ( Number.isNaN( then ) ) {
		return iso;
	}
	const seconds = Math.round( ( then - Date.now() ) / 1000 );
	if ( seconds <= 0 ) {
		return __( 'expired', 'dbvc' );
	}
	if ( seconds < 3600 ) {
		return sprintf(
			/* translators: %d: minutes until expiry */
			__( 'expires in %d min', 'dbvc' ),
			Math.max( 1, Math.round( seconds / 60 ) )
		);
	}
	return sprintf(
		/* translators: %d: hours until expiry */
		__( 'expires in %d h', 'dbvc' ),
		Math.round( seconds / 3600 )
	);
}

/**
 * Expanded prepare-receipt detail for one item: identity, container +
 * fingerprint, the patch (changed paths), the dependency ledger and blockers.
 *
 * @param {Object} props
 * @param {Object} props.item One receipt item from the connector.
 */
function ReceiptItem( { item } ) {
	return (
		<div className="dbvc-ce-receipt-item">
			<div className="dbvc-ce-receipt-item__head">
				<Badge state={ item.outcome } />
				<code>
					{ item.domain } · { item.instance_uid }
				</code>
				<span className="subtle">{ item.operation }</span>
			</div>
			<dl className="dbvc-ce-kv">
				<dt>{ __( 'Identity', 'dbvc' ) }</dt>
				<dd>
					{ item.identity?.storage_key ? (
						<>
							<code>{ item.identity.storage_key }</code>{ ' ' }
							<span className="subtle">
								{ item.identity.source }
							</span>
						</>
					) : (
						<span className="subtle">
							{ item.identity?.source ||
								__( 'unresolved', 'dbvc' ) }
						</span>
					) }
				</dd>
				{ item.container && (
					<>
						<dt>{ __( 'Container', 'dbvc' ) }</dt>
						<dd>
							<code>{ item.container }</code>
							{ item.storage_fingerprint && (
								<span className="subtle">
									{ ' ' }
									· { hashCell( item.storage_fingerprint ) }
								</span>
							) }
						</dd>
					</>
				) }
				{ item.patch && (
					<>
						<dt>{ __( 'Patch', 'dbvc' ) }</dt>
						<dd>
							{ item.patch.strategy }
							{ Array.isArray( item.patch.changed_paths ) &&
								item.patch.changed_paths.length > 0 && (
									<div style={ { marginTop: 4 } }>
										{ item.patch.changed_paths
											.slice( 0, 12 )
											.map( ( p, i ) => {
												const path =
													typeof p === 'string'
														? p
														: p.path;
												const value =
													typeof p === 'object'
														? p.after_value
														: undefined;
												return (
													<span
														key={ i }
														style={ {
															display: 'block',
														} }
													>
														<code>{ path }</code>
														{ typeof p ===
															'object' &&
															p.operation && (
																<span className="subtle">
																	{ ' ' }
																	({ ' ' }
																	{
																		p.operation
																	}
																	)
																</span>
															) }
														{ value !== undefined &&
															value !== null && (
																<>
																	{ ' → ' }
																	<span className="subtle">
																		{ String(
																			value
																		) }
																	</span>
																</>
															) }
													</span>
												);
											} ) }
										{ item.patch.changed_paths.length >
											12 && (
											<span className="subtle">…</span>
										) }
									</div>
								) }
						</dd>
					</>
				) }
				{ Array.isArray( item.dependencies ) &&
					item.dependencies.length > 0 && (
						<>
							<dt>{ __( 'Dependencies', 'dbvc' ) }</dt>
							<dd>
								{ item.dependencies.map( ( dep, i ) => (
									<span
										key={ i }
										style={ { display: 'block' } }
									>
										<Badge state={ dep.status }>
											{ dep.status }
										</Badge>{ ' ' }
										<code>
											{ dep.kind }:{ dep.ref }
										</code>
										{ dep.detail && (
											<span className="subtle">
												{ ' ' }
												· { dep.detail }
											</span>
										) }
									</span>
								) ) }
							</dd>
						</>
					) }
				{ Array.isArray( item.blockers ) &&
					item.blockers.length > 0 && (
						<>
							<dt>{ __( 'Blockers', 'dbvc' ) }</dt>
							<dd>
								{ item.blockers.map( ( b, i ) => (
									<Badge key={ i } state="blocked">
										{ b }
									</Badge>
								) ) }
							</dd>
						</>
					) }
			</dl>
		</div>
	);
}

/**
 * Hub Releases: a list of releases and, for the selected one, the
 * manifest → prepare → approve → execute stepper. Reporting and orchestration
 * only; execution happens on the target's own poll behind its apply gate.
 *
 * @param {Object}   props
 * @param {Array}    props.environments Registry rows (for the prepare target picker).
 * @param {string}   props.preset       release_uid to open on mount, if any.
 * @param {Function} props.notify
 * @param {Function} props.onChanged
 * @param {Function} props.onRollout    Open Rollouts with this sealed release preset.
 */
function Releases( { environments, preset, notify, onChanged, onRollout } ) {
	const [ releases, setReleases ] = useState( null );
	const [ selected, setSelected ] = useState( preset || '' );
	const [ detail, setDetail ] = useState( null ); // { release, items }
	const [ preparations, setPreparations ] = useState( [] );
	const [ approvals, setApprovals ] = useState( [] );
	const [ step, setStep ] = useState( 'manifest' );
	const [ busy, setBusy ] = useState( '' );
	const [ expanded, setExpanded ] = useState( {} ); // operation_id → receipt|null
	const [ execExpanded, setExecExpanded ] = useState( {} ); // approval_uid → receipt|null
	const [ prepareTarget, setPrepareTarget ] = useState( '' );
	const [ confirm, setConfirm ] = useState( null ); // approval preview
	const [ rollbackOf, setRollbackOf ] = useState( null ); // approval to roll back
	const enabled = useMemo(
		() => ( environments || [] ).filter( ( e ) => e.status === 'enabled' ),
		[ environments ]
	);

	const loadList = useCallback( async () => {
		try {
			setReleases(
				( await apiFetch( { path: 'agency/releases?limit=200' } ) )
					.releases || []
			);
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ notify ] );

	const loadDetail = useCallback(
		async ( uid ) => {
			if ( ! uid ) {
				setDetail( null );
				setPreparations( [] );
				setApprovals( [] );
				return;
			}
			try {
				const [ rel, preps, apps ] = await Promise.all( [
					apiFetch( {
						path: `agency/releases?release=${ encodeURIComponent(
							uid
						) }`,
					} ),
					apiFetch( {
						path: `agency/preparations?release=${ encodeURIComponent(
							uid
						) }&limit=200`,
					} ),
					apiFetch( { path: 'agency/approvals?limit=200' } ),
				] );
				setDetail( rel );
				setPreparations( preps.preparations || [] );
				setApprovals(
					( apps.approvals || [] ).filter(
						( a ) => a.release_uid === uid
					)
				);
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
		},
		[ notify ]
	);

	useEffect( () => {
		loadList();
	}, [ loadList ] );
	useEffect( () => {
		loadDetail( selected );
	}, [ selected, loadDetail ] );

	const refresh = async () => {
		await loadList();
		await loadDetail( selected );
		onChanged();
	};

	const withdraw = () =>
		run(
			`withdraw:${ selected }`,
			'agency/release-withdraw',
			{ release: selected },
			() => __( 'Release withdrawn.', 'dbvc' )
		);

	const requestPrepare = () => {
		if ( ! prepareTarget ) {
			return;
		}
		run(
			`prepare:${ prepareTarget }`,
			'agency/prepare-request',
			{ release: selected, target: prepareTarget },
			( res ) =>
				sprintf(
					/* translators: 1: target id, 2: operation id */
					__( 'Prepare requested on %1$s (%2$s).', 'dbvc' ),
					prepareTarget,
					res.operation_id || ''
				)
		);
	};

	const run = async ( key, path, data, success ) => {
		setBusy( key );
		try {
			const res = await apiFetch( { path, method: 'POST', data } );
			notify( 'success', success( res ) );
			setConfirm( null );
			setRollbackOf( null );
			await refresh();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const toggleReceipt = async ( operationId ) => {
		if ( expanded[ operationId ] !== undefined ) {
			setExpanded( ( e ) => ( { ...e, [ operationId ]: undefined } ) );
			return;
		}
		try {
			const full = await apiFetch( {
				path: `agency/preparations?operation=${ encodeURIComponent(
					operationId
				) }`,
			} );
			setExpanded( ( e ) => ( { ...e, [ operationId ]: full } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const toggleExecution = async ( approvalUid ) => {
		if ( execExpanded[ approvalUid ] !== undefined ) {
			setExecExpanded( ( e ) => ( {
				...e,
				[ approvalUid ]: undefined,
			} ) );
			return;
		}
		try {
			const full = await apiFetch( {
				path: `agency/approvals?approval=${ encodeURIComponent(
					approvalUid
				) }`,
			} );
			setExecExpanded( ( e ) => ( { ...e, [ approvalUid ]: full } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const rolledBackOps = useMemo(
		() =>
			new Set(
				approvals
					.filter(
						( a ) => a.kind === 'rollback' && a.state !== 'revoked'
					)
					.map( ( a ) => a.rolls_back_operation_id )
			),
		[ approvals ]
	);
	const canRollBack = ( approval ) =>
		approval.kind !== 'rollback' &&
		approval.state === 'consumed' &&
		[ 'applied', 'partial', 'compensated' ].includes(
			approval.execution_outcome
		) &&
		! rolledBackOps.has( approval.operation_id );

	const approvalFor = ( operationId ) =>
		approvals.find( ( a ) => a.operation_id === operationId );

	if ( ! releases ) {
		return <p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>;
	}

	return (
		<div className="dbvc-ce-grid dbvc-ce-grid--wide">
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Releases', 'dbvc' ) }</h2>
				</div>
				{ releases.length === 0 ? (
					<p className="dbvc-ce-empty">
						{ __(
							'No releases yet. Select outgoing objects in Compare and create one, or use wp dbvc agency release-create.',
							'dbvc'
						) }
					</p>
				) : (
					<table className="widefat striped">
						<thead>
							<tr>
								<th>{ __( 'Release', 'dbvc' ) }</th>
								<th>{ __( 'Source', 'dbvc' ) }</th>
								<th>{ __( 'State', 'dbvc' ) }</th>
								<th className="num">
									{ __( 'Items', 'dbvc' ) }
								</th>
								<th>{ __( 'Created', 'dbvc' ) }</th>
							</tr>
						</thead>
						<tbody>
							{ releases.map( ( rel ) => (
								<tr
									key={ rel.release_uid }
									aria-selected={
										rel.release_uid === selected
									}
									className={
										rel.release_uid === selected
											? 'dbvc-ce-row--active'
											: ''
									}
								>
									<td>
										<button
											type="button"
											className="dbvc-ce-linkbtn"
											onClick={ () => {
												setSelected( rel.release_uid );
												setStep( 'manifest' );
											} }
										>
											{ rel.release_uid }
										</button>
										{ rel.note && (
											<span
												className="subtle"
												style={ { display: 'block' } }
											>
												{ rel.note }
											</span>
										) }
									</td>
									<td>
										<code>{ rel.source }</code>
									</td>
									<td>
										<Badge state={ rel.state } />
									</td>
									<td className="num">{ rel.items }</td>
									<td>
										<span
											title={ absoluteTime(
												rel.created_at
											) }
										>
											{ relative( rel.created_at ) }
										</span>
									</td>
								</tr>
							) ) }
						</tbody>
					</table>
				) }
			</div>

			<div className="dbvc-tools-panel">
				{ ! detail ? (
					<p className="dbvc-ce-empty">
						{ __(
							'Select a release to see its pipeline.',
							'dbvc'
						) }
					</p>
				) : (
					<>
						<div className="dbvc-ce-panel__head">
							<h2>
								<code>{ detail.release.release_uid }</code>
							</h2>
							<span className="dbvc-ce-asof">
								<Badge state={ detail.release.state } /> ·{ ' ' }
								{ detail.release.source } →{ ' ' }
								{ hashCell( detail.release.digest ) }
							</span>
						</div>
						<ol
							className="dbvc-ce-steps"
							aria-label={ __( 'Release pipeline', 'dbvc' ) }
						>
							{ STEPPER.map( ( s, i ) => (
								<li key={ s.key }>
									<button
										type="button"
										aria-current={
											step === s.key ? 'step' : undefined
										}
										className={
											step === s.key ? 'is-active' : ''
										}
										onClick={ () => setStep( s.key ) }
									>
										<span className="dbvc-ce-steps__n">
											{ i + 1 }
										</span>{ ' ' }
										{ s.label }
									</button>
								</li>
							) ) }
						</ol>

						{ step === 'manifest' && (
							<>
								<table className="widefat striped">
									<thead>
										<tr>
											<th>{ __( 'Object', 'dbvc' ) }</th>
											<th>
												{ __( 'Operation', 'dbvc' ) }
											</th>
											<th>{ __( 'After', 'dbvc' ) }</th>
											<th>{ __( 'Payload', 'dbvc' ) }</th>
										</tr>
									</thead>
									<tbody>
										{ ( detail.items || [] ).map(
											( item ) => (
												<tr
													key={ `${ item.domain }|${ item.instance_uid }` }
												>
													<td>
														<span className="obj">
															{
																item.instance_uid
															}
														</span>
														<code>
															{ item.domain } ·{ ' ' }
															{ item.profile }
														</code>
													</td>
													<td>
														<Badge
															state={
																item.operation ===
																'delete'
																	? 'unresolved'
																	: 'directional'
															}
														>
															{ item.operation }
														</Badge>
													</td>
													<td>
														{ hashCell(
															item.after_hash
														) }
													</td>
													<td>
														<Badge
															state={ payloadTone(
																item.payload
															) }
														>
															{ item.payload }
														</Badge>
													</td>
												</tr>
											)
										) }
									</tbody>
								</table>
								<p className="dbvc-ce-empty">
									{ detail.release.state === 'sealed'
										? sprintf(
												/* translators: %s: seal time */
												__(
													'Sealed %s — every payload was verified against the manifest.',
													'dbvc'
												),
												detail.release.sealed_at
													? relative(
															detail.release
																.sealed_at
													  )
													: ''
										  )
										: __(
												'Collecting payloads: the source connector supplies the canonical bodies on its own poll. Only a sealed release can be prepared.',
												'dbvc'
										  ) }
								</p>
								{ detail.release.state === 'sealed' &&
									onRollout && (
										<button
											type="button"
											className="btn btn--small"
											onClick={ () =>
												onRollout( selected )
											}
										>
											{ __( 'Roll out…', 'dbvc' ) }
										</button>
									) }
								{ detail.release.state !== 'withdrawn' && (
									<button
										type="button"
										className="btn btn--small btn--danger"
										disabled={
											busy === `withdraw:${ selected }`
										}
										onClick={ withdraw }
									>
										{ __( 'Withdraw release', 'dbvc' ) }
									</button>
								) }
							</>
						) }

						{ step === 'prepare' && (
							<>
								{ preparations.length === 0 && (
									<p className="dbvc-ce-empty">
										{ __(
											'No prepare requests yet.',
											'dbvc'
										) }
									</p>
								) }
								{ preparations.map( ( prep ) => {
									const receipt =
										expanded[ prep.operation_id ];
									return (
										<div
											key={ prep.operation_id }
											className="dbvc-ce-prep"
										>
											<div className="dbvc-ce-prep__head">
												<Badge state={ prep.outcome } />
												<code>{ prep.target }</code>
												<span className="subtle">
													{ prep.ready } ready ·{ ' ' }
													{ prep.noop } noop ·{ ' ' }
													{ prep.blocked } blocked
												</span>
												{ prep.state === 'received' &&
													prep.expires_at && (
														<span className="subtle">
															{ countdown(
																prep.expires_at
															) }
														</span>
													) }
												{ prep.state === 'received' && (
													<button
														type="button"
														className="btn btn--small btn--ghost"
														aria-expanded={
															receipt !==
															undefined
														}
														onClick={ () =>
															toggleReceipt(
																prep.operation_id
															)
														}
													>
														{ receipt !== undefined
															? __(
																	'Hide receipt',
																	'dbvc'
															  )
															: __(
																	'Show receipt',
																	'dbvc'
															  ) }
													</button>
												) }
											</div>
											{ receipt && receipt.receipt && (
												<div className="dbvc-ce-prep__body">
													{ (
														receipt.receipt.items ||
														[]
													).map( ( item, i ) => (
														<ReceiptItem
															key={ i }
															item={ item }
														/>
													) ) }
													{ receipt.hub_notes && (
														<p
															className="dbvc-ce-empty"
															style={ {
																paddingBottom: 0,
															} }
														>
															{ sprintf(
																/* translators: %d: number of items disagreeing with the hub projection */
																__(
																	"Hub notes: %d item(s) disagree with the hub's last projection.",
																	'dbvc'
																),
																receipt
																	.hub_notes
																	.items_disagreeing_with_hub_projection ??
																	0
															) }
														</p>
													) }
												</div>
											) }
										</div>
									);
								} ) }
								{ detail.release.state === 'sealed' && (
									<div
										className="dbvc-ce-pair"
										style={ { marginTop: 12 } }
									>
										<div className="dbvc-ce-field">
											<label htmlFor="dbvc-ce-prep-target">
												{ __(
													'Request prepare on',
													'dbvc'
												) }
											</label>
											<select
												id="dbvc-ce-prep-target"
												value={ prepareTarget }
												onChange={ ( e ) =>
													setPrepareTarget(
														e.target.value
													)
												}
											>
												<option value="">
													{ __(
														'— target —',
														'dbvc'
													) }
												</option>
												{ enabled
													.filter(
														( e ) =>
															e.environment_id !==
															detail.release
																.source
													)
													.map( ( e ) => (
														<option
															key={
																e.environment_id
															}
															value={
																e.environment_id
															}
														>
															{ e.environment_id }
														</option>
													) ) }
											</select>
										</div>
										<button
											type="button"
											className="btn btn--primary"
											disabled={
												! prepareTarget ||
												busy ===
													`prepare:${ prepareTarget }`
											}
											onClick={ requestPrepare }
										>
											{ __( 'Request prepare', 'dbvc' ) }
										</button>
									</div>
								) }
							</>
						) }

						{ step === 'approve' && (
							<>
								{ preparations.filter(
									( p ) => p.state === 'received'
								).length === 0 && (
									<p className="dbvc-ce-empty">
										{ __(
											'No received receipts to approve yet.',
											'dbvc'
										) }
									</p>
								) }
								{ preparations
									.filter( ( p ) => p.state === 'received' )
									.map( ( prep ) => {
										const approval = approvalFor(
											prep.operation_id
										);
										const approvable =
											( prep.outcome === 'ready' ||
												prep.outcome === 'noop' ) &&
											countdown( prep.expires_at ) !==
												__( 'expired', 'dbvc' );
										return (
											<div
												key={ prep.operation_id }
												className="dbvc-ce-prep"
											>
												<div className="dbvc-ce-prep__head">
													<Badge
														state={ prep.outcome }
													/>
													<code>{ prep.target }</code>
													{ approval ? (
														<Badge
															state={
																approval.state
															}
														/>
													) : (
														<span className="subtle">
															{ countdown(
																prep.expires_at
															) }
														</span>
													) }
													{ ! approval &&
														approvable && (
															<button
																type="button"
																className="btn btn--small btn--primary"
																onClick={ () =>
																	setConfirm(
																		{
																			operation_id:
																				prep.operation_id,
																			target: prep.target,
																			target_epoch:
																				prep.target_epoch,
																			receipt_digest:
																				prep.receipt_digest,
																			release_digest:
																				detail
																					.release
																					.digest,
																			expires_at:
																				prep.expires_at,
																		}
																	)
																}
															>
																{ __(
																	'Approve…',
																	'dbvc'
																) }
															</button>
														) }
													{ approval &&
														approval.state ===
															'approved' && (
															<button
																type="button"
																className="btn btn--small btn--ghost"
																disabled={
																	busy ===
																	`revoke:${ approval.approval_uid }`
																}
																onClick={ () =>
																	run(
																		`revoke:${ approval.approval_uid }`,
																		'agency/revoke-approval',
																		{
																			approval:
																				approval.approval_uid,
																			reason: 'revoked from the page',
																		},
																		() =>
																			__(
																				'Approval revoked.',
																				'dbvc'
																			)
																	)
																}
															>
																{ __(
																	'Revoke',
																	'dbvc'
																) }
															</button>
														) }
												</div>
												{ ! approvable &&
													! approval && (
														<p
															className="dbvc-ce-empty"
															style={ {
																padding:
																	'4px 0 0',
															} }
														>
															{ __(
																'Not approvable: the receipt is blocked or expired. Prepare again.',
																'dbvc'
															) }
														</p>
													) }
											</div>
										);
									} ) }
							</>
						) }

						{ step === 'execute' && (
							<>
								<p
									className="dbvc-ce-empty"
									style={ { paddingTop: 0 } }
								>
									{ __(
										"Execution is not a button here: an approved operation runs on the target's next poll, behind its own apply gate. This shows the receipt once it has.",
										'dbvc'
									) }
								</p>
								{ approvals.length === 0 && (
									<p className="dbvc-ce-empty">
										{ __(
											'No approvals for this release yet.',
											'dbvc'
										) }
									</p>
								) }
								{ approvals.map( ( approval ) => {
									const exec =
										execExpanded[ approval.approval_uid ];
									return (
										<div
											key={ approval.approval_uid }
											className="dbvc-ce-prep"
										>
											<div className="dbvc-ce-prep__head">
												<Badge
													state={ approval.state }
												/>
												<code>{ approval.target }</code>
												{ approval.execution_outcome ? (
													<Badge
														state={
															approval.execution_outcome
														}
													/>
												) : (
													<span className="subtle">
														{ __(
															"awaiting the target's poll",
															'dbvc'
														) }
													</span>
												) }
												{ approval.executed_at && (
													<span
														className="subtle"
														title={ absoluteTime(
															approval.executed_at
														) }
													>
														{ relative(
															approval.executed_at
														) }
													</span>
												) }
												{ approval.kind ===
													'rollback' && (
													<Badge state="withdrawn">
														{ __(
															'rollback',
															'dbvc'
														) }
													</Badge>
												) }
												{ approval.execution_outcome && (
													<button
														type="button"
														className="btn btn--small btn--ghost"
														aria-expanded={
															exec !== undefined
														}
														onClick={ () =>
															toggleExecution(
																approval.approval_uid
															)
														}
													>
														{ exec !== undefined
															? __(
																	'Hide receipt',
																	'dbvc'
															  )
															: __(
																	'Show receipt',
																	'dbvc'
															  ) }
													</button>
												) }
												{ canRollBack( approval ) && (
													<button
														type="button"
														className="btn btn--small btn--danger"
														onClick={ () =>
															setRollbackOf(
																approval
															)
														}
													>
														{ __(
															'Roll back…',
															'dbvc'
														) }
													</button>
												) }
											</div>
											{ exec &&
												exec.execution_receipt && (
													<div className="dbvc-ce-prep__body">
														<dl className="dbvc-ce-kv">
															<dt>
																{ __(
																	'Counts',
																	'dbvc'
																) }
															</dt>
															<dd>
																{ Object.entries(
																	exec
																		.execution_receipt
																		.counts ||
																		{}
																)
																	.filter(
																		( [
																			,
																			v,
																		] ) =>
																			v >
																			0
																	)
																	.map(
																		( [
																			k,
																			v,
																		] ) =>
																			`${ v } ${ k }`
																	)
																	.join(
																		' · '
																	) || '—' }
															</dd>
														</dl>
														{ (
															exec
																.execution_receipt
																.items || []
														).map( ( item, i ) => (
															<div
																key={ i }
																className="dbvc-ce-receipt-item"
															>
																<div className="dbvc-ce-receipt-item__head">
																	<Badge
																		state={
																			item.outcome
																		}
																	/>
																	<code>
																		{
																			item.instance_uid
																		}
																	</code>
																	<span className="subtle">
																		{ item.verified
																			? __(
																					'verified',
																					'dbvc'
																			  )
																			: __(
																					'not verified',
																					'dbvc'
																			  ) }
																		{ item.error
																			? ` · ${ item.error }`
																			: '' }
																	</span>
																</div>
															</div>
														) ) }
														{ Array.isArray(
															exec
																.execution_receipt
																.warnings
														) &&
															exec.execution_receipt.warnings.map(
																( w, i ) => (
																	<p
																		key={
																			i
																		}
																		className="dbvc-inline-notice dbvc-inline-notice--warning"
																	>
																		<span>
																			{
																				w
																			}
																		</span>
																	</p>
																)
															) }
													</div>
												) }
										</div>
									);
								} ) }
							</>
						) }
					</>
				) }
			</div>

			{ confirm && (
				<Modal
					title={ __( 'Approve this operation?', 'dbvc' ) }
					onClose={ () => setConfirm( null ) }
				>
					<p>
						{ __(
							'Approving binds the exact release and receipt to this target and epoch. The target executes it on its next poll only if its apply gate is on; nothing is written now.',
							'dbvc'
						) }
					</p>
					<dl className="dbvc-ce-kv">
						<dt>{ __( 'Target · epoch', 'dbvc' ) }</dt>
						<dd>
							<code>{ confirm.target }</code> ·{ ' ' }
							<code>{ epochShort( confirm.target_epoch ) }</code>
						</dd>
						<dt>{ __( 'Release digest', 'dbvc' ) }</dt>
						<dd>{ hashCell( confirm.release_digest ) }</dd>
						<dt>{ __( 'Receipt digest', 'dbvc' ) }</dt>
						<dd>{ hashCell( confirm.receipt_digest ) }</dd>
						<dt>{ __( 'Receipt', 'dbvc' ) }</dt>
						<dd>{ countdown( confirm.expires_at ) }</dd>
					</dl>
					<div className="dbvc-ce-modal__foot">
						<button
							type="button"
							className="btn"
							onClick={ () => setConfirm( null ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--primary"
							disabled={
								busy === `approve:${ confirm.operation_id }`
							}
							onClick={ () =>
								run(
									`approve:${ confirm.operation_id }`,
									'agency/approve',
									{
										operation: confirm.operation_id,
										note: 'approved from the page',
									},
									() => __( 'Operation approved.', 'dbvc' )
								)
							}
						>
							{ __( 'Approve', 'dbvc' ) }
						</button>
					</div>
				</Modal>
			) }
			{ rollbackOf && (
				<Modal
					title={ __( 'Roll back this operation?', 'dbvc' ) }
					onClose={ () => setRollbackOf( null ) }
				>
					<p>
						{ __(
							"A reviewed rollback asks the target to restore the before image it journalled for this operation, guarded by the operation's after fingerprint. A container that changed since the apply is reported as a restore conflict and is never overwritten; nothing is written now.",
							'dbvc'
						) }
					</p>
					<dl className="dbvc-ce-kv">
						<dt>{ __( 'Operation', 'dbvc' ) }</dt>
						<dd>
							<code>{ rollbackOf.operation_id }</code>
						</dd>
						<dt>{ __( 'Target', 'dbvc' ) }</dt>
						<dd>
							<code>{ rollbackOf.target }</code>
						</dd>
						<dt>{ __( 'Reverses', 'dbvc' ) }</dt>
						<dd>
							<Badge state={ rollbackOf.execution_outcome } />
						</dd>
					</dl>
					<div className="dbvc-ce-modal__foot">
						<button
							type="button"
							className="btn"
							onClick={ () => setRollbackOf( null ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="btn btn--danger"
							disabled={
								busy === `rollback:${ rollbackOf.operation_id }`
							}
							onClick={ () =>
								run(
									`rollback:${ rollbackOf.operation_id }`,
									'agency/rollback',
									{
										operation: rollbackOf.operation_id,
										note: 'rolled back from the page',
									},
									( res ) =>
										sprintf(
											/* translators: %s: rollback operation id */
											__(
												'Rollback %s created; the target restores on its next poll.',
												'dbvc'
											),
											res.operation_id || ''
										)
								)
							}
						>
							{ __( 'Roll back', 'dbvc' ) }
						</button>
					</div>
				</Modal>
			) }
		</div>
	);
}

const OUTBOX_STATES = [ 'pending', 'delivered', 'acked', 'released' ];

/**
 * Connector Activity: the site's own outbox (produced observations), the inbox
 * of received observations (never applied), and the release receipts + execution
 * journal it produced. Reads only; the apply-gate state is a banner on Releases.
 *
 * @param {Object}   props
 * @param {Object}   props.connector Connector status report (apply gate, gate state).
 * @param {Function} props.notify
 * @param {Function} props.onRun     Runner dispatcher shared with the header.
 * @param {string}   props.running   Key of the runner in flight, if any.
 */
function ConnectorActivity( { connector, notify, onRun, running } ) {
	const [ panel, setPanel ] = useState( 'activity' );
	const [ outbox, setOutbox ] = useState( null );
	const [ inbox, setInbox ] = useState( null );
	const [ preparations, setPreparations ] = useState( null );
	const [ operations, setOperations ] = useState( null );
	const [ outboxFilter, setOutboxFilter ] = useState( '' );
	const [ domainFilter, setDomainFilter ] = useState( '' );
	const [ expanded, setExpanded ] = useState( {} );
	const [ journalExpanded, setJournalExpanded ] = useState( {} );
	const applyEnabled = !! connector?.connection?.apply_enabled;

	const load = useCallback( async () => {
		try {
			const [ ob, ib, prep, ops ] = await Promise.all( [
				apiFetch( { path: 'connected/outbox?limit=200' } ),
				apiFetch( { path: 'connected/inbox?limit=200' } ),
				apiFetch( { path: 'connected/preparations?limit=200' } ),
				apiFetch( { path: 'connected/operations?limit=200' } ),
			] );
			setOutbox( ob );
			setInbox( ib );
			setPreparations( prep );
			setOperations( ops );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ notify ] );

	useEffect( () => {
		load();
	}, [ load ] );

	const outboxRows = useMemo( () => {
		let rows = outbox?.events || [];
		if ( outboxFilter ) {
			rows = rows.filter( ( r ) => r.delivery_state === outboxFilter );
		}
		if ( domainFilter ) {
			rows = rows.filter( ( r ) => r.domain === domainFilter );
		}
		return rows;
	}, [ outbox, outboxFilter, domainFilter ] );

	const inboxBySource = useMemo( () => {
		const groups = {};
		( inbox?.items || [] ).forEach( ( item ) => {
			groups[ item.source_environment_id ] =
				groups[ item.source_environment_id ] || [];
			groups[ item.source_environment_id ].push( item );
		} );
		return Object.entries( groups );
	}, [ inbox ] );

	const toggleReceipt = async ( operationId ) => {
		if ( expanded[ operationId ] !== undefined ) {
			setExpanded( ( e ) => ( { ...e, [ operationId ]: undefined } ) );
			return;
		}
		try {
			const full = await apiFetch( {
				path: `connected/preparations?operation=${ encodeURIComponent(
					operationId
				) }`,
			} );
			setExpanded( ( e ) => ( { ...e, [ operationId ]: full } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const toggleJournal = async ( operationId ) => {
		if ( journalExpanded[ operationId ] !== undefined ) {
			setJournalExpanded( ( e ) => ( {
				...e,
				[ operationId ]: undefined,
			} ) );
			return;
		}
		try {
			const full = await apiFetch( {
				path: `connected/operations?operation=${ encodeURIComponent(
					operationId
				) }`,
			} );
			setJournalExpanded( ( e ) => ( { ...e, [ operationId ]: full } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const panels = [
		{ key: 'activity', label: __( 'Activity', 'dbvc' ) },
		{ key: 'inbox', label: __( 'Inbox', 'dbvc' ) },
		{ key: 'releases', label: __( 'Releases', 'dbvc' ) },
	];

	return (
		<div className="dbvc-tools-panel">
			<div className="dbvc-ce-panel__head">
				<h2>{ __( 'Connector activity', 'dbvc' ) }</h2>
				<span className="dbvc-ce-asof">
					{ __(
						"this site's own outbox, inbox and release receipts",
						'dbvc'
					) }
				</span>
			</div>
			<nav
				className="dbvc-section-nav"
				aria-label={ __( 'Activity panels', 'dbvc' ) }
				style={ { marginBottom: 12 } }
			>
				{ panels.map( ( p ) => (
					<button
						key={ p.key }
						type="button"
						aria-current={ panel === p.key ? 'page' : undefined }
						onClick={ () => setPanel( p.key ) }
					>
						{ p.label }
					</button>
				) ) }
			</nav>

			{ panel === 'activity' && (
				<>
					<div
						className="dbvc-ce-chips"
						role="group"
						aria-label={ __( 'Filter outbox', 'dbvc' ) }
					>
						{ OUTBOX_STATES.map( ( state ) => (
							<button
								key={ state }
								type="button"
								className="dbvc-status-badge"
								aria-pressed={ outboxFilter === state }
								onClick={ () =>
									setOutboxFilter(
										outboxFilter === state ? '' : state
									)
								}
							>
								<span className="n">
									{ outbox?.counts?.[ state ] ?? 0 }
								</span>{ ' ' }
								{ state }
							</button>
						) ) }
						{ DOMAINS.map( ( d ) => (
							<button
								key={ d }
								type="button"
								className="dbvc-status-badge"
								aria-pressed={ domainFilter === d }
								onClick={ () =>
									setDomainFilter(
										domainFilter === d ? '' : d
									)
								}
							>
								{ d }
							</button>
						) ) }
						<button
							type="button"
							className="btn btn--small btn--ghost"
							disabled={ running === 'reconcile' }
							onClick={ () =>
								onRun( {
									key: 'reconcile',
									label: __( 'Reconcile', 'dbvc' ),
									role: 'connector',
									path: 'connected/reconcile',
									data: domainFilter
										? { domain: domainFilter }
										: {},
									after: load,
								} )
							}
						>
							{ domainFilter
								? sprintf(
										/* translators: %s: domain */
										__( 'Reconcile %s', 'dbvc' ),
										domainFilter
								  )
								: __( 'Reconcile all', 'dbvc' ) }
						</button>
					</div>
					{ ! outbox && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ outbox && outboxRows.length === 0 && (
						<p className="dbvc-ce-empty">
							{ __(
								'No outbox events for this filter.',
								'dbvc'
							) }
						</p>
					) }
					{ outbox && outboxRows.length > 0 && (
						<table className="widefat striped">
							<thead>
								<tr>
									<th className="num">
										{ __( 'Seq', 'dbvc' ) }
									</th>
									<th>{ __( 'Object', 'dbvc' ) }</th>
									<th>{ __( 'Origin', 'dbvc' ) }</th>
									<th>{ __( 'Hash', 'dbvc' ) }</th>
									<th>{ __( 'Delivery', 'dbvc' ) }</th>
									<th>{ __( 'Observed', 'dbvc' ) }</th>
								</tr>
							</thead>
							<tbody>
								{ outboxRows.map( ( row ) => (
									<tr key={ row.event_id }>
										<td className="num">
											{ row.sequence }
										</td>
										<td>
											<span className="obj">
												{ row.instance_uid }
											</span>
											<code>
												{ row.domain }
												{ row.exists === 'no'
													? ' · absent'
													: '' }
											</code>
										</td>
										<td>
											{ row.origin ? (
												<Badge state="directional">
													{ row.origin }
												</Badge>
											) : (
												<span className="subtle">
													—
												</span>
											) }
										</td>
										<td>{ hashCell( row.hash ) }</td>
										<td>
											<Badge
												state={ row.delivery_state }
											/>
										</td>
										<td>
											<span
												title={ absoluteTime(
													row.created_at
												) }
											>
												{ relative( row.created_at ) }
											</span>
										</td>
									</tr>
								) ) }
							</tbody>
						</table>
					) }
				</>
			) }

			{ panel === 'inbox' && (
				<>
					<div className="dbvc-inline-notice dbvc-inline-notice--info">
						<p>
							{ __(
								'Received observations are stored for comparison and never applied to this site. Delivery is acknowledged only after the row is stored.',
								'dbvc'
							) }
						</p>
					</div>
					{ ! inbox && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ inbox && inboxBySource.length === 0 && (
						<p className="dbvc-ce-empty">
							{ __( 'No received observations.', 'dbvc' ) }
						</p>
					) }
					{ inboxBySource.map( ( [ sourceId, items ] ) => (
						<div key={ sourceId } style={ { marginBottom: 12 } }>
							<h3 style={ { margin: '0 0 6px', fontSize: 13 } }>
								<code>{ sourceId }</code>{ ' ' }
								<span className="subtle">
									{ sprintf(
										/* translators: %d: number of received observations */
										_n(
											'%d observation',
											'%d observations',
											items.length,
											'dbvc'
										),
										items.length
									) }
								</span>
							</h3>
							<table className="widefat striped">
								<thead>
									<tr>
										<th className="num">
											{ __( 'Seq', 'dbvc' ) }
										</th>
										<th>{ __( 'Object', 'dbvc' ) }</th>
										<th>{ __( 'Hash', 'dbvc' ) }</th>
										<th>{ __( 'Received', 'dbvc' ) }</th>
										<th>{ __( 'Acked', 'dbvc' ) }</th>
									</tr>
								</thead>
								<tbody>
									{ items.map( ( item ) => (
										<tr key={ item.delivery_id }>
											<td className="num">
												{ item.sequence }
											</td>
											<td>
												<span className="obj">
													{ item.instance_uid }
												</span>
												<code>
													{ item.domain } ·{ ' ' }
													{ item.profile }
												</code>
											</td>
											<td>
												{ hashCell( item.hash ) }
												{ item.exists === 'no' && (
													<span className="subtle">
														{ ' ' }
														{ __(
															'absent',
															'dbvc'
														) }
													</span>
												) }
											</td>
											<td>
												<span
													title={ absoluteTime(
														item.received_at
													) }
												>
													{ relative(
														item.received_at
													) }
												</span>
											</td>
											<td>
												{ item.acked_at ? (
													<Badge state="acked">
														{ __(
															'acked',
															'dbvc'
														) }
													</Badge>
												) : (
													<span className="subtle">
														{ __(
															'pending',
															'dbvc'
														) }
													</span>
												) }
											</td>
										</tr>
									) ) }
								</tbody>
							</table>
						</div>
					) ) }
				</>
			) }

			{ panel === 'releases' && (
				<>
					{ applyEnabled ? (
						<div className="dbvc-inline-notice dbvc-inline-notice--warning">
							<p>
								<strong>
									{ __( 'Apply is on.', 'dbvc' ) }
								</strong>{ ' ' }
								{ __(
									'Approved releases are executed here on the next poll with a conditional, journalled, verified write.',
									'dbvc'
								) }
							</p>
						</div>
					) : (
						<div className="dbvc-inline-notice dbvc-inline-notice--info">
							<p>
								<strong>
									{ __(
										'Apply is off — approved releases are not executed here.',
										'dbvc'
									) }
								</strong>{ ' ' }
								{ __(
									'Prepare receipts are still produced as dry runs.',
									'dbvc'
								) }
							</p>
						</div>
					) }

					<h3 style={ { fontSize: 13, margin: '12px 0 6px' } }>
						{ __( 'Prepare receipts', 'dbvc' ) }
					</h3>
					{ ! preparations && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ preparations &&
						( preparations.preparations || [] ).length === 0 && (
							<p className="dbvc-ce-empty">
								{ __(
									'No prepare receipts produced yet.',
									'dbvc'
								) }
							</p>
						) }
					{ ( preparations?.preparations || [] ).map( ( prep ) => {
						const full = expanded[ prep.operation_id ];
						return (
							<div
								key={ prep.operation_id }
								className="dbvc-ce-prep"
							>
								<div className="dbvc-ce-prep__head">
									<Badge state={ prep.outcome } />
									<code>{ prep.release_uid }</code>
									<span className="subtle">
										{ prep.ready } ready · { prep.noop }{ ' ' }
										noop · { prep.blocked } blocked
									</span>
									<span className="subtle">
										{ countdown( prep.expires_at ) }
									</span>
									{ prep.reported_at ? (
										<Badge state="received">
											{ __( 'reported', 'dbvc' ) }
										</Badge>
									) : (
										<span className="subtle">
											{ prep.report_error ||
												__( 'unreported', 'dbvc' ) }
										</span>
									) }
									<button
										type="button"
										className="btn btn--small btn--ghost"
										aria-expanded={ full !== undefined }
										onClick={ () =>
											toggleReceipt( prep.operation_id )
										}
									>
										{ full !== undefined
											? __( 'Hide items', 'dbvc' )
											: __( 'Show items', 'dbvc' ) }
									</button>
								</div>
								{ full && full.receipt && (
									<div className="dbvc-ce-prep__body">
										{ ( full.receipt.items || [] ).map(
											( item, i ) => (
												<ReceiptItem
													key={ i }
													item={ item }
												/>
											)
										) }
									</div>
								) }
							</div>
						);
					} ) }

					<h3 style={ { fontSize: 13, margin: '16px 0 6px' } }>
						{ __( 'Execution journal', 'dbvc' ) }
					</h3>
					{ operations &&
						( operations.operations || [] ).length === 0 && (
							<p className="dbvc-ce-empty">
								{ __(
									'Nothing has executed on this site.',
									'dbvc'
								) }
							</p>
						) }
					{ ( operations?.operations || [] ).map( ( op ) => {
						const full = journalExpanded[ op.operation_id ];
						return (
							<div
								key={ op.operation_id }
								className="dbvc-ce-prep"
							>
								<div className="dbvc-ce-prep__head">
									<Badge state={ op.state } />
									<Badge state={ op.outcome } />
									<code>{ op.release_uid }</code>
									<span className="subtle">
										{ op.applied } applied · { op.stale }{ ' ' }
										stale · { op.failed } failed
									</span>
									{ op.finished_at && (
										<span
											className="subtle"
											title={ absoluteTime(
												op.finished_at
											) }
										>
											{ relative( op.finished_at ) }
										</span>
									) }
									{ ! op.reported_at && op.report_error && (
										<Badge state="failed">
											{ op.report_error }
										</Badge>
									) }
									<button
										type="button"
										className="btn btn--small btn--ghost"
										aria-expanded={ full !== undefined }
										onClick={ () =>
											toggleJournal( op.operation_id )
										}
									>
										{ full !== undefined
											? __( 'Hide steps', 'dbvc' )
											: __( 'Show steps', 'dbvc' ) }
									</button>
								</div>
								{ full &&
									Array.isArray(
										full.execution_receipt?.journal
									) && (
										<div className="dbvc-ce-prep__body">
											<ol className="dbvc-ce-journal">
												{ full.execution_receipt.journal.map(
													( entry, i ) => (
														<li key={ i }>
															{ entry.container && (
																<code>
																	{
																		entry.container
																	}
																</code>
															) }{ ' ' }
															{ entry.step }
															{ entry.result
																? ` → ${ entry.result }`
																: '' }
															{ entry.storage_key
																? ` (${ entry.storage_key })`
																: '' }
														</li>
													)
												) }
											</ol>
										</div>
									) }
							</div>
						);
					} ) }
				</>
			) }
		</div>
	);
}

/**
 * Per-target delivery queues as "astage 7 pending · 0 acked", oldest age when pending.
 *
 * @param {Object} deliveries Map of target id to counters.
 * @return {string} Summary text.
 */
function deliveriesText( deliveries ) {
	const entries = Object.entries( deliveries || {} );
	if ( ! entries.length ) {
		return '—';
	}
	return entries
		.map( ( [ target, v ] ) => {
			if ( ! v || typeof v !== 'object' ) {
				return `${ target } ${ v }`;
			}
			const parts = [
				sprintf(
					/* translators: %d: number of pending deliveries */
					__( '%d pending', 'dbvc' ),
					v.pending ?? 0
				),
				sprintf(
					/* translators: %d: number of acknowledged deliveries */
					__( '%d acked', 'dbvc' ),
					v.acked ?? 0
				),
			];
			if ( v.cancelled ) {
				parts.push(
					sprintf(
						/* translators: %d: number of cancelled deliveries */
						__( '%d cancelled', 'dbvc' ),
						v.cancelled
					)
				);
			}
			return `${ target }: ${ parts.join( ' · ' ) }`;
		} )
		.join( ' — ' );
}

/* ---------- Header ---------- */

function Header( { overview, loading, onRefresh, runners, onRun, running } ) {
	const [ open, setOpen ] = useState( false );
	const menuRef = useRef( null );
	useEffect( () => {
		if ( ! open ) {
			return undefined;
		}
		const close = ( event ) => {
			if (
				menuRef.current &&
				! menuRef.current.contains( event.target )
			) {
				setOpen( false );
			}
		};
		document.addEventListener( 'mousedown', close );
		return () => document.removeEventListener( 'mousedown', close );
	}, [ open ] );

	const connector = overview?.connector;
	const hub = overview?.hub;
	return (
		<header className="dbvc-ce__header">
			<div>
				<h1 className="dbvc-ce__title">
					{ __( 'Connected Environments', 'dbvc' ) }
				</h1>
				<div className="dbvc-ce__meta">
					{ overview?.roles?.hub && (
						<span className="dbvc-ce-role">
							<span className="dbvc-ce-role__dot" />{ ' ' }
							{ __( 'Hub', 'dbvc' ) } ·{ ' ' }
							<code>
								{ hub?.environments?.[ 0 ]?.agency_id ||
									'studio' }
							</code>
						</span>
					) }
					{ overview?.roles?.connector && (
						<span className="dbvc-ce-role">
							<span
								className={ `dbvc-ce-role__dot${
									connector?.identity?.enrollment_state ===
									'enrolled'
										? ''
										: ' dbvc-ce-role__dot--muted'
								}` }
							/>{ ' ' }
							{ __( 'Connector', 'dbvc' ) } ·{ ' ' }
							{ connector?.identity?.enrollment_state ===
							'enrolled' ? (
								<>
									{ __( 'enrolled as', 'dbvc' ) }{ ' ' }
									<code>
										{ connector.identity.environment_id }
									</code>
								</>
							) : (
								connector?.identity?.enrollment_state ||
								__( 'not enrolled', 'dbvc' )
							) }
						</span>
					) }
					<span className="dbvc-ce-asof">
						{ hub?.schema?.version
							? sprintf(
									/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
									__(
										'Hub schema v%1$d · freshness window %2$s h',
										'dbvc'
									),
									hub.schema.version,
									Math.round(
										( hub.freshness_seconds || 86400 ) /
											3600
									)
							  ) + ' · '
							: '' }
						{ overview?.generated_at
							? sprintf(
									/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
									__( 'as of %s', 'dbvc' ),
									new Date(
										overview.generated_at
									).toLocaleString()
							  )
							: '' }
					</span>
				</div>
			</div>
			<div className="dbvc-ce__actions">
				<button
					type="button"
					className="btn btn--ghost"
					onClick={ onRefresh }
					disabled={ loading }
				>
					{ loading
						? __( 'Refreshing…', 'dbvc' )
						: __( 'Refresh', 'dbvc' ) }
				</button>
				{ runners.length > 0 && (
					<div className="dbvc-ce-menu" ref={ menuRef }>
						<button
							type="button"
							className="btn"
							aria-haspopup="menu"
							aria-expanded={ open }
							onClick={ () => setOpen( ! open ) }
							disabled={ !! running }
						>
							{ running
								? sprintf(
										/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
										__( 'Running %s…', 'dbvc' ),
										running
								  )
								: __( 'Run now ▾', 'dbvc' ) }
						</button>
						{ open && (
							<ul className="dbvc-ce-menu__list" role="menu">
								{ runners.map( ( runner ) => (
									<li key={ runner.key } role="none">
										<button
											type="button"
											role="menuitem"
											onClick={ () => {
												setOpen( false );
												onRun( runner );
											} }
										>
											{ runner.label }
										</button>
									</li>
								) ) }
							</ul>
						) }
					</div>
				) }
			</div>
		</header>
	);
}

/* ---------- Overview ---------- */

function StatCard( { label, value, detail } ) {
	return (
		<div className="dbvc-tools-panel dbvc-ce-stat">
			<div className="dbvc-ce-stat__label">{ label }</div>
			<div className="dbvc-ce-stat__value">{ value }</div>
			<div className="dbvc-ce-stat__detail">{ detail }</div>
		</div>
	);
}

function HubOverview( { hub, onNavigate } ) {
	const environments = useMemo( () => hub?.environments || [], [ hub ] );
	const freshness = hub?.freshness_seconds || 86400;
	const counts = useMemo( () => {
		const out = { enabled: 0, held: 0, revoked: 0, stale: 0 };
		environments.forEach( ( env ) => {
			out[ env.status ] = ( out[ env.status ] || 0 ) + 1;
			const contact = seenAt( env )
				? new Date( seenAt( env ).replace( ' ', 'T' ) + 'Z' ).getTime()
				: 0;
			if (
				env.status === 'enabled' &&
				( ! contact || Date.now() - contact > freshness * 1000 )
			) {
				out.stale += 1;
			}
		} );
		return out;
	}, [ environments, freshness ] );
	const reviews = hub?.reviews || {};
	const releases = hub?.releases || {};
	const preparations = hub?.preparations || {};
	const approvals = hub?.approvals || {};
	const awaiting =
		( reviews.classified || 0 ) +
		( preparations.received || 0 ) +
		( approvals.approved || 0 );
	const attention = [];
	environments
		.filter( ( env ) => env.status === 'held' )
		.forEach( ( env ) =>
			attention.push( {
				key: `held-${ env.environment_id }`,
				state: 'held',
				title: sprintf(
					/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
					__( '%s is held', 'dbvc' ),
					env.label || env.environment_id
				),
				detail: `${ env.hold_reason || '' } · ${ __(
					'last seen',
					'dbvc'
				) } ${ relative( seenAt( env ) ) }`,
			} )
		);
	environments
		.filter( ( env ) => env.status === 'enabled' )
		.forEach( ( env ) => {
			const contact = seenAt( env )
				? new Date( seenAt( env ).replace( ' ', 'T' ) + 'Z' ).getTime()
				: 0;
			if ( ! contact || Date.now() - contact > freshness * 1000 ) {
				attention.push( {
					key: `stale-${ env.environment_id }`,
					state: 'stale',
					title: sprintf(
						/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
						__(
							'%s has not reported inside the freshness window',
							'dbvc'
						),
						env.label || env.environment_id
					),
					detail: `${ __( 'last seen', 'dbvc' ) } ${ relative(
						seenAt( env )
					) } · ${ __(
						'its projections read unknown, never clean',
						'dbvc'
					) }`,
				} );
			}
		} );
	if ( reviews.classified ) {
		attention.push( {
			key: 'reviews',
			state: 'classified',
			title: sprintf(
				/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
				__(
					'%d review item(s) classified and waiting for a decision',
					'dbvc'
				),
				reviews.classified
			),
			detail: __( 'Framework → Reviews (slice A4)', 'dbvc' ),
		} );
	}
	if ( preparations.received ) {
		attention.push( {
			key: 'receipts',
			state: 'ready',
			title: sprintf(
				/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
				__( '%d prepare receipt(s) received', 'dbvc' ),
				preparations.received
			),
			detail: __( 'Releases → Prepare (slice A5)', 'dbvc' ),
		} );
	}
	if ( approvals.approved ) {
		attention.push( {
			key: 'approvals',
			state: 'expiring',
			title: sprintf(
				/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
				__( '%d approval(s) open and not yet executed', 'dbvc' ),
				approvals.approved
			),
			detail: __(
				"Executed on the target's next poll while its apply gate is on",
				'dbvc'
			),
		} );
	}
	return (
		<>
			<div className="dbvc-ce-stats">
				<StatCard
					label={ __( 'Environments', 'dbvc' ) }
					value={ environments.length }
					detail={
						<>
							{ counts.enabled } { __( 'enabled', 'dbvc' ) } ·{ ' ' }
							{ counts.held || 0 } { __( 'held', 'dbvc' ) } ·{ ' ' }
							{ counts.stale ? (
								<Badge state="stale">
									{ counts.stale } { __( 'stale', 'dbvc' ) }
								</Badge>
							) : (
								`0 ${ __( 'stale', 'dbvc' ) }`
							) }
						</>
					}
				/>
				<StatCard
					label={ __( 'Framework', 'dbvc' ) }
					value={ hub?.definitions ?? 0 }
					detail={ sprintf(
						/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
						__( '%1$d definition(s) · %2$d override(s)', 'dbvc' ),
						hub?.definitions ?? 0,
						hub?.overrides ?? 0
					) }
				/>
				<StatCard
					label={ __( 'Releases', 'dbvc' ) }
					value={ releases.total || 0 }
					detail={ sprintf(
						/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
						__(
							'%1$d sealed · %2$d collecting payloads · %3$d withdrawn',
							'dbvc'
						),
						releases.sealed || 0,
						releases.open || 0,
						releases.withdrawn || 0
					) }
				/>
				<StatCard
					label={ __( 'Awaiting you', 'dbvc' ) }
					value={ awaiting }
					detail={ sprintf(
						/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
						__(
							'%1$d reviews · %2$d receipts · %3$d approvals open',
							'dbvc'
						),
						reviews.classified || 0,
						preparations.received || 0,
						approvals.approved || 0
					) }
				/>
			</div>
			<div className="dbvc-ce-grid">
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Attention', 'dbvc' ) }</h2>
						<span className="dbvc-ce-asof">
							{ __(
								'Built from environment state, reviews, receipts and approvals · nothing here runs by itself',
								'dbvc'
							) }
						</span>
					</div>
					{ attention.length === 0 ? (
						<p className="dbvc-ce-loading">
							{ __(
								'Nothing needs a decision right now. Zero is shown against the last received reports, not as proof of a clean fleet.',
								'dbvc'
							) }
						</p>
					) : (
						<ul className="dbvc-ce-attention">
							{ attention.map( ( item ) => (
								<li
									key={ item.key }
									className="dbvc-ce-attention__item"
								>
									<Badge state={ item.state } />
									<div className="dbvc-ce-attention__what">
										<strong>{ item.title }</strong>
										<span>{ item.detail }</span>
									</div>
									<span />
								</li>
							) ) }
						</ul>
					) }
				</div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Hub', 'dbvc' ) }</h2>
					</div>
					<dl className="dbvc-ce-kv">
						<dt>{ __( 'Events received', 'dbvc' ) }</dt>
						<dd>
							{ hub?.events?.total ?? 0 } ·{ ' ' }
							{ __( 'pending routing', 'dbvc' ) }{ ' ' }
							{ hub?.events?.pending ?? 0 }
						</dd>
						<dt>{ __( 'Deliveries', 'dbvc' ) }</dt>
						<dd>{ deliveriesText( hub?.deliveries ) }</dd>
						<dt>{ __( 'Baselines', 'dbvc' ) }</dt>
						<dd>{ hub?.baselines ?? 0 }</dd>
						<dt>{ __( 'Protocol', 'dbvc' ) }</dt>
						<dd>
							{ hub?.protocol?.protocol } ·{ ' ' }
							{ __( 'canonicalizer', 'dbvc' ) } v
							{ hub?.protocol?.canonicalizer_version }
						</dd>
					</dl>
					<p style={ { marginTop: 12 } }>
						<button
							type="button"
							className="btn btn--small btn--ghost"
							onClick={ () => onNavigate( 'settings' ) }
						>
							{ __( 'Settings', 'dbvc' ) }
						</button>
					</p>
				</div>
			</div>
		</>
	);
}

function ConnectorOverview( { connector, onRun, running } ) {
	const connection = connector?.connection || {};
	const identity = connector?.identity || {};
	const jobs = connector?.jobs || {};
	const outbox = connector?.outbox || {};
	const domains = connector?.domains || {};
	const scheduler = connector?.scheduler || {};
	const enrolled = identity.enrollment_state === 'enrolled';
	return (
		<>
			{ connector?.gate_state === 'ready' &&
				! connection.apply_enabled && (
					<div className="dbvc-inline-notice dbvc-inline-notice--info">
						<p>
							<strong>{ __( 'Apply is off.', 'dbvc' ) }</strong>{ ' ' }
							{ __(
								'Approved releases are not executed on this site. Turn it on under Settings only when this environment should accept studio releases.',
								'dbvc'
							) }
						</p>
					</div>
				) }
			{ connection.apply_enabled && (
				<div className="dbvc-inline-notice dbvc-inline-notice--warning">
					<p>
						<strong>{ __( 'Apply is on.', 'dbvc' ) }</strong>{ ' ' }
						{ __(
							'Releases the hub approved for this environment are executed on its next poll with a conditional, journalled, verified write.',
							'dbvc'
						) }
					</p>
				</div>
			) }
			<div
				className="dbvc-ce-stats"
				style={ { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' } }
			>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Connection', 'dbvc' ) }</h2>
						<Badge
							state={
								enrolled
									? connection.state || 'enrolled'
									: identity.enrollment_state ||
									  'uninitialized'
							}
						/>
					</div>
					<dl className="dbvc-ce-kv">
						<dt>{ __( 'Environment', 'dbvc' ) }</dt>
						<dd>
							<code>{ identity.environment_id || '—' }</code>
						</dd>
						<dt>{ __( 'Epoch', 'dbvc' ) }</dt>
						<dd>
							<code>{ identity.installation_epoch || '—' }</code>
						</dd>
						<dt>{ __( 'Hub', 'dbvc' ) }</dt>
						<dd>
							{ connection.hub_url ? (
								<code>{ connection.hub_url }</code>
							) : (
								__( 'none', 'dbvc' )
							) }
						</dd>
						<dt>{ __( 'Principal', 'dbvc' ) }</dt>
						<dd>
							{ connection.principal ? (
								<code>{ connection.principal }</code>
							) : (
								__( 'none', 'dbvc' )
							) }
						</dd>
						{ connection.hold_reason ? (
							<>
								<dt>{ __( 'Hold', 'dbvc' ) }</dt>
								<dd>
									<Badge state="held" />{ ' ' }
									{ connection.hold_reason }
								</dd>
							</>
						) : null }
						<dt>{ __( 'Last delivery', 'dbvc' ) }</dt>
						<dd>
							{ connection.delivery?.finished_at
								? `${ relative(
										connection.delivery.finished_at
								  ) } · ${ __( 'sent', 'dbvc' ) } ${
										connection.delivery.sent
								  } · ${ __( 'delivered', 'dbvc' ) } ${
										connection.delivery.delivered
								  }`
								: __( 'never', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Last poll', 'dbvc' ) }</dt>
						<dd>
							{ connection.last_poll?.finished_at
								? relative( connection.last_poll.finished_at )
								: __( 'never', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Scheduler', 'dbvc' ) }</dt>
						<dd>{ schedulerText( scheduler ) }</dd>
					</dl>
				</div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Coverage', 'dbvc' ) }</h2>
					</div>
					<dl className="dbvc-ce-kv">
						{ Object.entries( domains ).map(
							( [ domain, info ] ) => (
								<div
									key={ domain }
									style={ { display: 'contents' } }
								>
									<dt>
										<code>{ domain }</code>
									</dt>
									<dd>
										<Badge
											state={
												info.coverage === 'available'
													? 'available'
													: 'unavailable'
											}
										/>{ ' ' }
										{ info.reason
											? `${ info.reason } · `
											: '' }
										{ info.objects
											? sprintf(
													/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
													__(
														'%1$d present · %2$d absent · %3$d incomplete',
														'dbvc'
													),
													info.objects.present || 0,
													info.objects.absent || 0,
													info.objects.incomplete || 0
											  )
											: '' }
									</dd>
								</div>
							)
						) }
					</dl>
				</div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Pending work', 'dbvc' ) }</h2>
					</div>
					<dl className="dbvc-ce-kv">
						<dt>{ __( 'Dirty markers', 'dbvc' ) }</dt>
						<dd>
							{ jobs.total || 0 } · { jobs.due || 0 }{ ' ' }
							{ __( 'due', 'dbvc' ) } · { jobs.leased || 0 }{ ' ' }
							{ __( 'leased', 'dbvc' ) } · { jobs.errored || 0 }{ ' ' }
							{ __( 'errored', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Outbox', 'dbvc' ) }</dt>
						<dd>
							{ outbox.pending || 0 } { __( 'pending', 'dbvc' ) }{ ' ' }
							· { outbox.delivered || 0 }{ ' ' }
							{ __( 'delivered', 'dbvc' ) } ·{ ' ' }
							{ outbox.rejected || 0 }{ ' ' }
							{ __( 'rejected', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Inbox', 'dbvc' ) }</dt>
						<dd>
							{ connection.inbox?.total || 0 }{ ' ' }
							{ __( 'received', 'dbvc' ) } ·{ ' ' }
							{ connection.inbox?.unacked || 0 }{ ' ' }
							{ __( 'awaiting ack', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Receipts', 'dbvc' ) }</dt>
						<dd>
							{ connection.preparations?.total || 0 }{ ' ' }
							{ __( 'produced', 'dbvc' ) } ·{ ' ' }
							{ connection.preparations?.unreported || 0 }{ ' ' }
							{ __( 'unreported', 'dbvc' ) }
						</dd>
						<dt>{ __( 'Executions', 'dbvc' ) }</dt>
						<dd>
							{ connection.operations?.total || 0 } ·{ ' ' }
							{ connection.operations?.unreported || 0 }{ ' ' }
							{ __( 'unreported', 'dbvc' ) }
						</dd>
					</dl>
					<p
						className="dbvc-ce__actions"
						style={ { marginTop: 12, flexWrap: 'wrap' } }
					>
						{ [
							[ 'process', __( 'Observe now', 'dbvc' ) ],
							[ 'deliver', __( 'Deliver now', 'dbvc' ) ],
							[ 'poll', __( 'Poll now', 'dbvc' ) ],
							[ 'release', __( 'Run release work', 'dbvc' ) ],
						].map( ( [ key, label ] ) => (
							<button
								key={ key }
								type="button"
								className="btn btn--small"
								disabled={
									!! running ||
									( key !== 'process' && ! enrolled )
								}
								onClick={ () =>
									onRun( { key, label, role: 'connector' } )
								}
							>
								{ label }
							</button>
						) ) }
					</p>
				</div>
			</div>
		</>
	);
}

/* ---------- Settings ---------- */

function Settings( { overview, onSaved, notify } ) {
	const connectorSettings = overview?.settings?.connector || {};
	const hubSettings = overview?.settings?.hub || {};
	const [ connectorEnabled, setConnectorEnabled ] = useState(
		connectorSettings.dbvc_addon_connected_environments_enabled === '1'
	);
	const [ applyEnabled, setApplyEnabled ] = useState(
		connectorSettings.dbvc_addon_connected_environments_apply_enabled ===
			'1'
	);
	const [ hubEnabled, setHubEnabled ] = useState(
		hubSettings.dbvc_addon_agency_control_enabled === '1'
	);
	const [ hubUrl, setHubUrl ] = useState(
		overview?.connector?.connection?.hub_url || ''
	);
	const [ token, setToken ] = useState( '' );
	const [ busy, setBusy ] = useState( '' );

	useEffect( () => {
		setConnectorEnabled(
			connectorSettings.dbvc_addon_connected_environments_enabled === '1'
		);
		setApplyEnabled(
			connectorSettings.dbvc_addon_connected_environments_apply_enabled ===
				'1'
		);
		setHubEnabled( hubSettings.dbvc_addon_agency_control_enabled === '1' );
	}, [ overview ] ); // eslint-disable-line react-hooks/exhaustive-deps

	const [ confirmApply, setConfirmApply ] = useState( false );
	const applyTurningOn =
		applyEnabled &&
		connectorSettings.dbvc_addon_connected_environments_apply_enabled !==
			'1';

	const save = async () => {
		if ( applyTurningOn && ! confirmApply ) {
			setConfirmApply( true );
			return;
		}
		setConfirmApply( false );
		setBusy( 'settings' );
		try {
			const result = await apiFetch( {
				path: 'connected-admin/settings',
				method: 'POST',
				data: {
					connector: {
						enabled: connectorEnabled,
						apply_enabled: applyEnabled,
					},
					hub: { enabled: hubEnabled },
				},
			} );
			if ( result.errors && result.errors.length ) {
				notify( 'warning', result.errors.join( ' ' ) );
			} else {
				notify( 'success', __( 'Settings saved.', 'dbvc' ) );
			}
			if ( ! result.page_available ) {
				notify(
					'warning',
					__(
						'Both modules are now off: this page disappears on the next load. Re-enable from Configure → Add-ons.',
						'dbvc'
					)
				);
			}
			onSaved();
		} catch ( error ) {
			notify( 'error', errorMessage( error ) );
		}
		setBusy( '' );
	};

	const enroll = async () => {
		setBusy( 'enroll' );
		try {
			const result = await apiFetch( {
				path: 'connected/enroll',
				method: 'POST',
				data: { hub: hubUrl, token },
			} );
			setToken( '' );
			notify(
				'success',
				sprintf(
					/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
					__( 'Enrolled as %1$s (%2$s).', 'dbvc' ),
					result.environment_id,
					result.connection_state
				)
			);
			onSaved();
		} catch ( error ) {
			notify( 'error', errorMessage( error ) );
		}
		setBusy( '' );
	};

	const resume = async () => {
		setBusy( 'resume' );
		try {
			const result = await apiFetch( {
				path: 'connected/resume',
				method: 'POST',
				data: {},
			} );
			notify(
				'success',
				sprintf(
					/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
					__( 'Connection state: %s', 'dbvc' ),
					result.connection_state || JSON.stringify( result )
				)
			);
			onSaved();
		} catch ( error ) {
			notify( 'error', errorMessage( error ) );
		}
		setBusy( '' );
	};

	const enrolled =
		overview?.connector?.identity?.enrollment_state === 'enrolled';
	return (
		<div className="dbvc-ce-grid">
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Connector', 'dbvc' ) }</h2>
				</div>
				<label
					className="dbvc-ce-check"
					htmlFor="dbvc-ce-connector-enabled"
				>
					<input
						id="dbvc-ce-connector-enabled"
						type="checkbox"
						checked={ connectorEnabled }
						onChange={ ( e ) =>
							setConnectorEnabled( e.target.checked )
						}
					/>
					<span>
						{ __(
							'Enable Connected Environments (connector)',
							'dbvc'
						) }
						<span className="description">
							{ __(
								'Observation, outbox, enrollment, inbox, prepare receipts. Never applies content by itself.',
								'dbvc'
							) }
						</span>
					</span>
				</label>
				<label
					className="dbvc-ce-check"
					htmlFor="dbvc-ce-apply-enabled"
				>
					<input
						id="dbvc-ce-apply-enabled"
						type="checkbox"
						checked={ applyEnabled }
						disabled={ ! connectorEnabled }
						onChange={ ( e ) =>
							setApplyEnabled( e.target.checked )
						}
					/>
					<span>
						{ __(
							'Allow approved releases to be applied here',
							'dbvc'
						) }
						<span className="description">
							{ __(
								"Off by default. Executes only releases the hub approved for this environment, after this site's own prepare receipt, with a conditional write that refuses a container edited in the meantime. Bricks global classes and variables only in this release.",
								'dbvc'
							) }
						</span>
					</span>
				</label>
				{ overview?.roles?.connector && (
					<>
						<h3 style={ { fontSize: 13, margin: '16px 0 8px' } }>
							{ __( 'Enrollment', 'dbvc' ) }
						</h3>
						{ enrolled ? (
							<p
								className="description"
								style={ { margin: '0 0 8px' } }
							>
								{ sprintf(
									/* translators: placeholders are counts, identifiers or relative times shown in the Connected Environments page */
									__(
										'Enrolled as %1$s with %2$s. Enrolling again rotates the epoch and re-emits every object.',
										'dbvc'
									),
									overview.connector.identity.environment_id,
									overview.connector.connection.hub_url
								) }
							</p>
						) : null }
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-hub-url">
								{ __( 'Hub URL', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-hub-url"
								type="url"
								className="regular-text"
								value={ hubUrl }
								onChange={ ( e ) =>
									setHubUrl( e.target.value )
								}
								placeholder="https://studio.example/"
							/>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-token">
								{ __( 'Invitation token', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-token"
								type="password"
								className="regular-text"
								value={ token }
								onChange={ ( e ) => setToken( e.target.value ) }
								autoComplete="off"
								placeholder={ __(
									'pasted once, never shown again',
									'dbvc'
								) }
							/>
						</div>
						<p className="dbvc-ce__actions">
							<button
								type="button"
								className="btn btn--primary"
								disabled={ !! busy || ! hubUrl || ! token }
								onClick={ enroll }
							>
								{ busy === 'enroll'
									? __( 'Enrolling…', 'dbvc' )
									: __( 'Enroll', 'dbvc' ) }
							</button>
							<button
								type="button"
								className="btn btn--ghost"
								disabled={ !! busy || ! enrolled }
								onClick={ resume }
							>
								{ busy === 'resume'
									? __( 'Checking…', 'dbvc' )
									: __( 'Resume connection', 'dbvc' ) }
							</button>
						</p>
					</>
				) }
			</div>
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Hub', 'dbvc' ) }</h2>
					</div>
					<label
						className="dbvc-ce-check"
						htmlFor="dbvc-ce-hub-enabled"
					>
						<input
							id="dbvc-ce-hub-enabled"
							type="checkbox"
							checked={ hubEnabled }
							onChange={ ( e ) =>
								setHubEnabled( e.target.checked )
							}
						/>
						<span>
							{ __(
								'Enable Agency Control (studio hub)',
								'dbvc'
							) }
							<span className="description">
								{ __(
									'Enrollment invitations, application-password principals per environment, durable receipt, routing, comparison, framework review, releases and approvals. Needs neither Bricks nor the connector.',
									'dbvc'
								) }
							</span>
						</span>
					</label>
					{ overview?.hub && (
						<dl className="dbvc-ce-kv">
							<dt>{ __( 'Schema', 'dbvc' ) }</dt>
							<dd>
								v{ overview.hub.schema?.version } ·{ ' ' }
								{ overview.hub.schema?.transactional === false
									? __( 'non-transactional storage', 'dbvc' )
									: __( 'transactional', 'dbvc' ) }
							</dd>
							<dt>{ __( 'Freshness window', 'dbvc' ) }</dt>
							<dd>
								{ Math.round(
									( overview.hub.freshness_seconds ||
										86400 ) / 3600
								) }{ ' ' }
								h{ ' ' }
								<span className="subtle">
									(
									<code>
										dbvc_agency_control_freshness_seconds
									</code>
									)
								</span>
							</dd>
						</dl>
					) }
				</div>
				<div className="dbvc-tools-panel" style={ { marginTop: 12 } }>
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Emergency stop', 'dbvc' ) }</h2>
					</div>
					<p className="description" style={ { margin: 0 } }>
						{ __( 'Define', 'dbvc' ) }{ ' ' }
						<code>DBVC_CONNECTED_EMERGENCY_DISABLE</code> /{ ' ' }
						<code>DBVC_AGENCY_EMERGENCY_DISABLE</code>{ ' ' }
						{ __(
							'in wp-config.php to stop either module regardless of these settings.',
							'dbvc'
						) }
					</p>
				</div>
				{ confirmApply && (
					<div
						className="dbvc-inline-notice dbvc-inline-notice--warning"
						role="alertdialog"
						aria-labelledby="dbvc-ce-confirm-apply"
					>
						<p id="dbvc-ce-confirm-apply">
							<strong>{ __( 'Turn on apply?', 'dbvc' ) }</strong>{ ' ' }
							{ __(
								'Releases the studio hub approves for this environment will be executed on its next poll: conditional, journalled, verified writes to Bricks global classes and variables. Nothing runs without an explicit approval on the hub.',
								'dbvc'
							) }
						</p>
						<p className="dbvc-ce__actions">
							<button
								type="button"
								className="btn btn--primary btn--small"
								onClick={ save }
							>
								{ __( 'Confirm and save', 'dbvc' ) }
							</button>
							<button
								type="button"
								className="btn btn--ghost btn--small"
								onClick={ () => setConfirmApply( false ) }
							>
								{ __( 'Cancel', 'dbvc' ) }
							</button>
						</p>
					</div>
				) }
				<p className="dbvc-ce__actions" style={ { marginTop: 12 } }>
					<button
						type="button"
						className="btn btn--primary"
						disabled={ !! busy || confirmApply }
						onClick={ save }
					>
						{ busy === 'settings'
							? __( 'Saving…', 'dbvc' )
							: __( 'Save settings', 'dbvc' ) }
					</button>
				</p>
			</div>
		</div>
	);
}

/* ---------- Environment configuration import / export ---------- */

const CONFIG_ROW_STATES = {
	new: __( 'new', 'dbvc' ),
	changed: __( 'changes', 'dbvc' ),
	cleared: __( 'clears', 'dbvc' ),
	unchanged: __( 'unchanged', 'dbvc' ),
	no_invitation: __( 'no invitation', 'dbvc' ),
	other_hub: __( 'other hub', 'dbvc' ),
	blocked_other_hub: __( 'blocked', 'dbvc' ),
	blocked_expired: __( 'expired', 'dbvc' ),
	blocked_disabled: __( 'blocked', 'dbvc' ),
};

function configValue( value ) {
	if ( value === true ) {
		return __( 'on', 'dbvc' );
	}
	if ( value === false ) {
		return __( 'off', 'dbvc' );
	}
	if ( Array.isArray( value ) ) {
		return value.length ? value.join( ', ' ) : __( '(none)', 'dbvc' );
	}
	if ( value && typeof value === 'object' ) {
		const keys = Object.keys( value );
		return keys.length
			? sprintf(
					/* translators: %s: comma-separated post-type slugs */
					__( 'policy for %s', 'dbvc' ),
					keys.join( ', ' )
			  )
			: __( '(none)', 'dbvc' );
	}
	return String( value ?? '' );
}

/**
 * Import a `dbvc-connected-config/1` file (preview → apply bound to the
 * previewed checksum), export this site's policy, and show what the site is
 * configured with now. The invitation token is never displayed: the server
 * returns only its digest, and the file text stays in memory until applied.
 *
 * @param {Object}   props
 * @param {Function} props.notify    Toast callback.
 * @param {Function} props.onApplied Reload the overview after an apply.
 */
function ConfigImport( { notify, onApplied } ) {
	const [ inventory, setInventory ] = useState( null );
	const [ fileText, setFileText ] = useState( '' );
	const [ fileName, setFileName ] = useState( '' );
	const [ preview, setPreview ] = useState( null );
	const [ problems, setProblems ] = useState( [] );
	const [ result, setResult ] = useState( null );
	const [ busy, setBusy ] = useState( '' );
	const [ includeGate, setIncludeGate ] = useState( false );
	const [ confirmGate, setConfirmGate ] = useState( false );
	const fileInput = useRef( null );

	const loadInventory = useCallback( async () => {
		try {
			setInventory(
				await apiFetch( { path: 'connected-admin/config' } )
			);
		} catch ( error ) {
			notify( 'error', errorMessage( error ) );
		}
	}, [ notify ] );

	useEffect( () => {
		loadInventory();
	}, [] ); // eslint-disable-line react-hooks/exhaustive-deps

	const reset = () => {
		setFileText( '' );
		setFileName( '' );
		setPreview( null );
		setProblems( [] );
		setConfirmGate( false );
		if ( fileInput.current ) {
			fileInput.current.value = '';
		}
	};

	const runPreview = async ( text ) => {
		setBusy( 'preview' );
		setPreview( null );
		setProblems( [] );
		setResult( null );
		try {
			setPreview(
				await apiFetch( {
					path: 'connected-admin/config/preview',
					method: 'POST',
					data: { bundle: text },
				} )
			);
		} catch ( error ) {
			setProblems(
				( error?.data?.errors || [] ).length
					? error.data.errors
					: [ errorMessage( error ) ]
			);
		}
		setBusy( '' );
	};

	const pick = ( event ) => {
		const file = event.target.files && event.target.files[ 0 ];
		reset();
		setResult( null );
		if ( ! file ) {
			return;
		}
		const max = inventory?.limits?.max_bytes || 65536;
		if ( file.size > max ) {
			setProblems( [
				sprintf(
					/* translators: %d: byte limit */
					__(
						'The file is larger than the %d byte limit, so nothing was read.',
						'dbvc'
					),
					max
				),
			] );
			return;
		}
		const reader = new window.FileReader();
		reader.onload = () => {
			const text = String( reader.result || '' );
			setFileText( text );
			setFileName( file.name );
			runPreview( text );
		};
		reader.onerror = () =>
			setProblems( [ __( 'The file could not be read.', 'dbvc' ) ] );
		reader.readAsText( file );
	};

	const turnsGateOn = ( preview?.rows || [] ).some(
		( row ) => row.safety_gate && row.state !== 'unchanged'
	);
	const changes = ( preview?.rows || [] ).filter(
		( row ) => row.state !== 'unchanged'
	).length;
	const willEnroll = preview?.enrollment?.state === 'will_enroll';
	let applyLabel = __( 'Apply', 'dbvc' );
	if ( busy === 'apply' ) {
		applyLabel = __( 'Applying…', 'dbvc' );
	} else if ( confirmGate ) {
		applyLabel = __( 'Confirm and apply', 'dbvc' );
	} else if ( willEnroll ) {
		applyLabel = __( 'Apply and enroll', 'dbvc' );
	}

	const apply = async () => {
		if ( turnsGateOn && ! confirmGate ) {
			setConfirmGate( true );
			return;
		}
		setBusy( 'apply' );
		try {
			const applied = await apiFetch( {
				path: 'connected-admin/config/apply',
				method: 'POST',
				data: { bundle: fileText, checksum: preview.checksum },
			} );
			setResult( applied );
			setInventory( applied.inventory || inventory );
			const enrollment = applied.enrollment || {};
			if ( enrollment.attempted && ! enrollment.ok ) {
				notify(
					'error',
					sprintf(
						/* translators: 1: number of settings changed, 2: error message */
						__(
							'Configuration applied (%1$d change(s)), but enrollment failed: %2$s',
							'dbvc'
						),
						applied.changed,
						enrollment.error || enrollment.error_code || ''
					)
				);
			} else {
				notify(
					'success',
					enrollment.attempted
						? sprintf(
								/* translators: 1: number of settings changed, 2: environment id */
								__(
									'Configuration applied (%1$d change(s)); enrolled as %2$s.',
									'dbvc'
								),
								applied.changed,
								enrollment.environment_id
						  )
						: sprintf(
								/* translators: %d: number of settings changed */
								__(
									'Configuration applied (%d change(s)).',
									'dbvc'
								),
								applied.changed
						  )
				);
			}
			( applied.errors || [] ).forEach( ( message ) =>
				notify( 'warning', message )
			);
			reset();
			onApplied();
		} catch ( error ) {
			setProblems(
				( error?.data?.blocking || [] ).length
					? error.data.blocking
					: [ errorMessage( error ) ]
			);
			setConfirmGate( false );
		}
		setBusy( '' );
	};

	const download = async () => {
		setBusy( 'export' );
		try {
			const exported = await apiFetch( {
				path:
					'connected-admin/config/export' +
					( includeGate ? '?include_apply_enabled=1' : '' ),
			} );
			downloadJson(
				exported.json,
				exported.filename || 'dbvc-connected-config.json'
			);
			notify( 'success', __( 'Configuration file downloaded.', 'dbvc' ) );
		} catch ( error ) {
			notify( 'error', errorMessage( error ) );
		}
		setBusy( '' );
	};

	const policy = inventory?.connector || {};
	const enrollment = inventory?.enrollment || {};
	const POLICY_LABELS = [
		[ 'enabled', __( 'Connector enabled', 'dbvc' ) ],
		[ 'apply_enabled', __( 'Apply gate', 'dbvc' ) ],
		[ 'post_domains', __( 'Observed post types', 'dbvc' ) ],
		[ 'post_apply_domains', __( 'Post types releases may apply', 'dbvc' ) ],
		[ 'bricks_domains', __( 'Opt-in Bricks domains', 'dbvc' ) ],
		[ 'post_type_meta', __( 'Per-type meta & term policy', 'dbvc' ) ],
		[ 'receipt_values', __( 'Before/after values in receipts', 'dbvc' ) ],
	];

	return (
		<div
			className="dbvc-ce-grid dbvc-ce-config"
			style={ { marginTop: 16 } }
		>
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Import configuration', 'dbvc' ) }</h2>
				</div>
				<p className="description" style={ { marginTop: 0 } }>
					{ __(
						'Set this site up from one dbvc-connected-config/1 file: the hub URL, a single-use invitation and the agency connector policy. Nothing is written until you review the preview and apply it. The file never carries another site’s identity or credential.',
						'dbvc'
					) }
				</p>
				<div className="dbvc-ce-field">
					<label htmlFor="dbvc-ce-config-file">
						{ __( 'Configuration file (.json)', 'dbvc' ) }
					</label>
					<input
						id="dbvc-ce-config-file"
						ref={ fileInput }
						type="file"
						accept="application/json,.json"
						disabled={ !! busy }
						onChange={ pick }
					/>
				</div>
				{ busy === 'preview' && (
					<p className="description">
						{ __( 'Checking the file…', 'dbvc' ) }
					</p>
				) }
				{ problems.length > 0 && (
					<div
						className="dbvc-inline-notice dbvc-inline-notice--error"
						role="alert"
					>
						<p>
							<strong>
								{ __( 'Nothing was imported.', 'dbvc' ) }
							</strong>
						</p>
						<ul className="dbvc-ce-config__problems">
							{ problems.map( ( line, index ) => (
								<li key={ index }>{ line }</li>
							) ) }
						</ul>
					</div>
				) }
				{ preview && (
					<>
						<dl
							className="dbvc-ce-kv"
							style={ { marginBottom: 8 } }
						>
							<dt>{ __( 'File', 'dbvc' ) }</dt>
							<dd>
								{ fileName }{ ' ' }
								<span className="subtle">
									{ sprintf(
										/* translators: 1: byte count, 2: short checksum */
										__(
											'%1$d bytes · sha256 %2$s',
											'dbvc'
										),
										preview.bytes,
										preview.checksum_digest
									) }
								</span>
							</dd>
							{ preview.label && (
								<>
									<dt>{ __( 'Label', 'dbvc' ) }</dt>
									<dd>{ preview.label }</dd>
								</>
							) }
							<dt>{ __( 'Generated', 'dbvc' ) }</dt>
							<dd>
								{ preview.generated_at }
								{ preview.generated_by
									? ` · ${ preview.generated_by }`
									: '' }
							</dd>
						</dl>
						{ ( preview.warnings || [] ).map( ( warning ) => (
							<div
								key={ warning.code }
								className="dbvc-inline-notice dbvc-inline-notice--warning"
							>
								<p>{ warning.message }</p>
							</div>
						) ) }
						<table className="widefat striped dbvc-ce-config__table">
							<thead>
								<tr>
									<th scope="col">
										{ __( 'Setting', 'dbvc' ) }
									</th>
									<th scope="col">
										{ __( 'Result', 'dbvc' ) }
									</th>
									<th scope="col">{ __( 'Now', 'dbvc' ) }</th>
									<th scope="col">
										{ __( 'In the file', 'dbvc' ) }
									</th>
								</tr>
							</thead>
							<tbody>
								{ preview.rows.map( ( row ) => (
									<tr key={ row.key }>
										<td>
											{ row.label }
											{ row.safety_gate && (
												<>
													{ ' ' }
													<Badge state="held">
														{ __(
															'safety gate',
															'dbvc'
														) }
													</Badge>
												</>
											) }
											{ row.note && (
												<span className="description">
													{ row.note }
												</span>
											) }
										</td>
										<td>
											<Badge state={ row.state }>
												{ row.enrollment_state ===
												'will_enroll'
													? __(
															'will enroll',
															'dbvc'
													  )
													: CONFIG_ROW_STATES[
															row.state
													  ] || row.state }
											</Badge>
										</td>
										<td className="dbvc-ce-config__value">
											{ row.current }
										</td>
										<td className="dbvc-ce-config__value">
											{ row.incoming }
											{ ( row.added || [] ).length >
												0 && (
												<span className="description">
													{ sprintf(
														/* translators: %s: comma-separated slugs */
														__( '+ %s', 'dbvc' ),
														row.added.join( ', ' )
													) }
												</span>
											) }
											{ ( row.removed || [] ).length >
												0 && (
												<span className="description">
													{ sprintf(
														/* translators: %s: comma-separated slugs */
														__( '− %s', 'dbvc' ),
														row.removed.join( ', ' )
													) }
												</span>
											) }
										</td>
									</tr>
								) ) }
							</tbody>
						</table>
						{ ( preview.blocking || [] ).length > 0 && (
							<div
								className="dbvc-inline-notice dbvc-inline-notice--error"
								role="alert"
							>
								<p>
									<strong>
										{ __(
											'This file cannot be applied here.',
											'dbvc'
										) }
									</strong>
								</p>
								<ul className="dbvc-ce-config__problems">
									{ preview.blocking.map( ( line, index ) => (
										<li key={ index }>{ line }</li>
									) ) }
								</ul>
							</div>
						) }
						{ confirmGate && (
							<div
								className="dbvc-inline-notice dbvc-inline-notice--warning"
								role="alertdialog"
								aria-labelledby="dbvc-ce-config-confirm-gate"
							>
								<p id="dbvc-ce-config-confirm-gate">
									<strong>
										{ __( 'Turn on apply?', 'dbvc' ) }
									</strong>{ ' ' }
									{ __(
										'This file turns on the apply gate: releases the hub approves for this environment will be written here on its next poll.',
										'dbvc'
									) }
								</p>
							</div>
						) }
						<p
							className="dbvc-ce__actions"
							style={ { marginTop: 12 } }
						>
							<button
								type="button"
								className="btn btn--primary"
								disabled={
									!! busy ||
									! preview.can_apply ||
									( changes === 0 && ! willEnroll )
								}
								onClick={ apply }
							>
								{ applyLabel }
							</button>
							<button
								type="button"
								className="btn btn--ghost"
								disabled={ !! busy }
								onClick={ reset }
							>
								{ __( 'Cancel', 'dbvc' ) }
							</button>
							{ changes === 0 &&
								! willEnroll &&
								preview.can_apply && (
									<span className="subtle">
										{ __(
											'This site already matches the file.',
											'dbvc'
										) }
									</span>
								) }
						</p>
					</>
				) }
				{ result && (
					<p className="description" role="status">
						{ sprintf(
							/* translators: 1: number of settings changed, 2: UTC time */
							__(
								'Last import: %1$d setting(s) changed at %2$s UTC. Recorded in the DBVC activity log.',
								'dbvc'
							),
							result.changed,
							result.applied_at
						) }
					</p>
				) }
			</div>
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Current configuration', 'dbvc' ) }</h2>
				</div>
				{ ! inventory ? (
					<p className="description">{ __( 'Loading…', 'dbvc' ) }</p>
				) : (
					<>
						<dl className="dbvc-ce-kv">
							{ POLICY_LABELS.map( ( [ key, label ] ) => (
								<Fragment key={ key }>
									<dt>{ label }</dt>
									<dd>{ configValue( policy[ key ] ) }</dd>
								</Fragment>
							) ) }
							<dt>{ __( 'Hub', 'dbvc' ) }</dt>
							<dd>
								{ enrollment.enrolled
									? sprintf(
											/* translators: 1: hub URL, 2: environment id */
											__( '%1$s as %2$s', 'dbvc' ),
											enrollment.hub_url,
											enrollment.environment_id
									  )
									: __( 'not enrolled', 'dbvc' ) }
							</dd>
						</dl>
						{ ( inventory.warnings || [] ).map( ( warning ) => (
							<div
								key={ warning.code }
								className="dbvc-inline-notice dbvc-inline-notice--warning"
							>
								<p>{ warning.message }</p>
							</div>
						) ) }
						<h3 style={ { fontSize: 13, margin: '16px 0 8px' } }>
							{ __( 'Export', 'dbvc' ) }
						</h3>
						<p className="description" style={ { marginTop: 0 } }>
							{ __(
								'Download this site’s connector policy (and the hub URL when enrolled) to set up other client sites the same way. It never includes this site’s identity, credential or an invitation.',
								'dbvc'
							) }
						</p>
						<label
							className="dbvc-ce-check"
							htmlFor="dbvc-ce-config-include-gate"
						>
							<input
								id="dbvc-ce-config-include-gate"
								type="checkbox"
								checked={ includeGate }
								onChange={ ( e ) =>
									setIncludeGate( e.target.checked )
								}
							/>
							<span>
								{ __(
									'Include the apply-gate setting',
									'dbvc'
								) }
								<span className="description">
									{ __(
										'Off: importing sites keep their own apply gate.',
										'dbvc'
									) }
								</span>
							</span>
						</label>
						<p className="dbvc-ce__actions">
							<button
								type="button"
								className="btn btn--ghost"
								disabled={ !! busy }
								onClick={ download }
							>
								{ busy === 'export'
									? __( 'Preparing…', 'dbvc' )
									: __( 'Download configuration', 'dbvc' ) }
							</button>
						</p>
					</>
				) }
			</div>
		</div>
	);
}

/* ---------- Rollouts ---------- */

function cohortLabel( index ) {
	return index === 0
		? __( 'Canary', 'dbvc' )
		: sprintf(
				/* translators: %d: cohort number (2, 3, …) */
				__( 'Cohort %d', 'dbvc' ),
				index + 1
		  );
}

function Rollouts( { environments, preset, notify, onChanged } ) {
	const [ rollouts, setRollouts ] = useState( null );
	const [ releasesList, setReleasesList ] = useState( [] );
	const [ selected, setSelected ] = useState( '' );
	const [ detail, setDetail ] = useState( null ); // { rollout, targets }
	const [ busy, setBusy ] = useState( '' );
	const [ composing, setComposing ] = useState( false );
	const [ composeRelease, setComposeRelease ] = useState( preset || '' );
	const [ plan, setPlan ] = useState( {} ); // environment_id → cohort index (string)
	const [ note, setNote ] = useState( '' );
	const [ confirmWithdraw, setConfirmWithdraw ] = useState( false );
	const [ evidence, setEvidence ] = useState( {} ); // approval_uid → inspector payload|undefined
	const [ pruning, setPruning ] = useState( false );
	const [ pruneDays, setPruneDays ] = useState( 30 );
	const [ pruneInfo, setPruneInfo ] = useState( null ); // dry-run result

	const enabled = useMemo(
		() => ( environments || [] ).filter( ( e ) => e.status === 'enabled' ),
		[ environments ]
	);
	const sealed = useMemo(
		() => releasesList.filter( ( r ) => r.state === 'sealed' ),
		[ releasesList ]
	);
	const composeSource = useMemo(
		() =>
			sealed.find( ( r ) => r.release_uid === composeRelease )?.source ||
			'',
		[ sealed, composeRelease ]
	);
	const assignable = useMemo(
		() => enabled.filter( ( e ) => e.environment_id !== composeSource ),
		[ enabled, composeSource ]
	);

	const loadList = useCallback( async () => {
		try {
			const [ list, rels ] = await Promise.all( [
				apiFetch( { path: 'agency/rollouts?limit=200' } ),
				apiFetch( { path: 'agency/releases?limit=200' } ),
			] );
			setRollouts( list.rollouts || [] );
			setReleasesList( rels.releases || [] );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ notify ] );

	const loadDetail = useCallback(
		async ( uid ) => {
			if ( ! uid ) {
				setDetail( null );
				return;
			}
			try {
				setDetail(
					await apiFetch( {
						path: `agency/rollouts?rollout=${ encodeURIComponent(
							uid
						) }`,
					} )
				);
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
		},
		[ notify ]
	);

	useEffect( () => {
		loadList();
	}, [ loadList ] );
	useEffect( () => {
		loadDetail( selected );
	}, [ selected, loadDetail ] );
	useEffect( () => {
		if ( preset ) {
			setComposing( true );
			setComposeRelease( preset );
		}
	}, [ preset ] );

	const refresh = async () => {
		await loadList();
		await loadDetail( selected );
		onChanged();
	};

	const run = async ( key, path, data, success, after ) => {
		setBusy( key );
		try {
			const res = await apiFetch( { path, method: 'POST', data } );
			notify( 'success', success( res ) );
			if ( after ) {
				after( res );
			}
			await refresh();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const cohortsFromPlan = () => {
		const byIndex = {};
		Object.keys( plan ).forEach( ( env ) => {
			const idx = plan[ env ];
			if ( idx === '' || idx === undefined || idx === null ) {
				return;
			}
			const i = Number( idx );
			byIndex[ i ] = byIndex[ i ] || [];
			byIndex[ i ].push( env );
		} );
		return Object.keys( byIndex )
			.map( Number )
			.sort( ( a, b ) => a - b )
			.map( ( i ) => byIndex[ i ] );
	};

	const cohorts = cohortsFromPlan();
	const canCreate = !! composeRelease && cohorts.length > 0;

	const create = () =>
		run(
			'create',
			'agency/rollout-create',
			{ release: composeRelease, cohorts, note },
			( res ) =>
				sprintf(
					/* translators: %s: rollout id */
					__( 'Rollout %s created.', 'dbvc' ),
					res.rollout?.rollout_uid || ''
				),
			( res ) => {
				setComposing( false );
				setPlan( {} );
				setNote( '' );
				setComposeRelease( '' );
				setSelected( res.rollout?.rollout_uid || '' );
			}
		);

	const advance = () =>
		run(
			`advance:${ selected }`,
			'agency/rollout-advance',
			{ rollout: selected },
			() => __( 'Rollout advanced.', 'dbvc' )
		);
	const pause = () =>
		run(
			`pause:${ selected }`,
			'agency/rollout-pause',
			{ rollout: selected },
			() => __( 'Rollout paused; later cohorts will not start.', 'dbvc' )
		);
	const resume = () =>
		run(
			`resume:${ selected }`,
			'agency/rollout-resume',
			{ rollout: selected },
			() => __( 'Rollout resumed.', 'dbvc' )
		);
	const withdraw = () =>
		run(
			`withdraw:${ selected }`,
			'agency/rollout-withdraw',
			{ rollout: selected },
			() => __( 'Rollout withdrawn.', 'dbvc' ),
			() => setConfirmWithdraw( false )
		);
	const retry = ( target ) =>
		run(
			`retry:${ target }`,
			'agency/rollout-retry',
			{ rollout: selected, target },
			() =>
				sprintf(
					/* translators: %s: target environment id */
					__(
						'Target %s reset to pending; resume to re-drive it.',
						'dbvc'
					),
					target
				)
		);

	const toggleEvidence = async ( approvalUid ) => {
		if ( ! approvalUid ) {
			return;
		}
		if ( evidence[ approvalUid ] !== undefined ) {
			setEvidence( ( e ) => ( { ...e, [ approvalUid ]: undefined } ) );
			return;
		}
		try {
			const full = await apiFetch( {
				path: `agency/approvals?approval=${ encodeURIComponent(
					approvalUid
				) }`,
			} );
			setEvidence( ( e ) => ( { ...e, [ approvalUid ]: full } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const previewPrune = async ( days ) => {
		try {
			setPruneInfo(
				await apiFetch( {
					path: 'agency/rollout-prune',
					method: 'POST',
					data: { days: Number( days ), dry_run: true },
				} )
			);
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};
	const openPrune = () => {
		setPruning( true );
		setPruneInfo( null );
		previewPrune( pruneDays );
	};
	const doPrune = async () => {
		setBusy( 'prune' );
		try {
			const res = await apiFetch( {
				path: 'agency/rollout-prune',
				method: 'POST',
				data: { days: Number( pruneDays ), dry_run: false },
			} );
			notify(
				'success',
				sprintf(
					/* translators: %d: number of rollouts removed */
					__( 'Pruned %d finished rollout(s).', 'dbvc' ),
					res.pruned || 0
				)
			);
			setPruning( false );
			setPruneInfo( null );
			setSelected( '' );
			setDetail( null );
			await loadList();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	if ( ! rollouts ) {
		return <p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>;
	}

	const rollout = detail?.rollout || null;
	const targets = detail?.targets || [];
	const byCohort = {};
	targets.forEach( ( t ) => {
		byCohort[ t.cohort ] = byCohort[ t.cohort ] || [];
		byCohort[ t.cohort ].push( t );
	} );
	const cohortIndexes = Object.keys( byCohort )
		.map( Number )
		.sort( ( a, b ) => a - b );

	return (
		<div className="dbvc-ce-grid dbvc-ce-grid--wide">
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Rollouts', 'dbvc' ) }</h2>
					<div className="dbvc-ce-actions">
						<button
							type="button"
							className="button"
							onClick={ openPrune }
						>
							{ __( 'Prune finished…', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="button"
							onClick={ () => setComposing( ( c ) => ! c ) }
							aria-expanded={ composing }
						>
							{ composing
								? __( 'Close', 'dbvc' )
								: __( 'New rollout…', 'dbvc' ) }
						</button>
					</div>
				</div>
				<p className="dbvc-ce-hint">
					{ __(
						'A fleet rollout stages one sealed release across ordered cohorts of targets — the canary first. Each target is an ordinary single-environment operation; a cohort opens the next only once every target verifies, and one failure pauses the rest. It is not one distributed transaction.',
						'dbvc'
					) }
				</p>
				{ composing && (
					<div className="dbvc-ce-rollout-composer">
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-rollout-release">
								{ __( 'Sealed release', 'dbvc' ) }
							</label>
							<select
								id="dbvc-ce-rollout-release"
								value={ composeRelease }
								onChange={ ( e ) =>
									setComposeRelease( e.target.value )
								}
							>
								<option value="">
									{ __( 'Select a release…', 'dbvc' ) }
								</option>
								{ sealed.map( ( r ) => (
									<option
										key={ r.release_uid }
										value={ r.release_uid }
									>
										{ `${ r.release_uid } · ${ r.source } · ${ r.items } item(s)` }
									</option>
								) ) }
							</select>
						</div>
						{ sealed.length === 0 && (
							<p className="dbvc-ce-empty">
								{ __(
									'No sealed releases. Seal a release in Releases first.',
									'dbvc'
								) }
							</p>
						) }
						{ !! composeRelease && (
							<>
								<p className="dbvc-ce-hint">
									{ __(
										'Assign each target to a cohort. Canary runs first; higher cohorts run in order, each gated on the previous. Leave a target Excluded to omit it.',
										'dbvc'
									) }
								</p>
								<table className="widefat striped">
									<thead>
										<tr>
											<th>{ __( 'Target', 'dbvc' ) }</th>
											<th>{ __( 'Cohort', 'dbvc' ) }</th>
										</tr>
									</thead>
									<tbody>
										{ assignable.length === 0 && (
											<tr>
												<td colSpan={ 2 }>
													<span className="dbvc-ce-empty">
														{ __(
															'No enabled targets other than the release source.',
															'dbvc'
														) }
													</span>
												</td>
											</tr>
										) }
										{ assignable.map( ( env ) => (
											<tr key={ env.environment_id }>
												<td>
													<code>
														{ env.environment_id }
													</code>
													{ env.label ? (
														<span className="dbvc-ce-muted">
															{ ' ' }
															{ env.label }
														</span>
													) : null }
												</td>
												<td>
													<select
														value={
															plan[
																env
																	.environment_id
															] ?? ''
														}
														onChange={ ( e ) =>
															setPlan(
																( p ) => ( {
																	...p,
																	[ env.environment_id ]:
																		e.target
																			.value,
																} )
															)
														}
													>
														<option value="">
															{ __(
																'Excluded',
																'dbvc'
															) }
														</option>
														{ [ 0, 1, 2, 3, 4 ].map(
															( i ) => (
																<option
																	key={ i }
																	value={ i }
																>
																	{ cohortLabel(
																		i
																	) }
																</option>
															)
														) }
													</select>
												</td>
											</tr>
										) ) }
									</tbody>
								</table>
								<div className="dbvc-ce-field">
									<label htmlFor="dbvc-ce-rollout-note">
										{ __( 'Note (optional)', 'dbvc' ) }
									</label>
									<input
										id="dbvc-ce-rollout-note"
										type="text"
										value={ note }
										maxLength={ 191 }
										onChange={ ( e ) =>
											setNote( e.target.value )
										}
									/>
								</div>
								<div className="dbvc-ce-plan-summary">
									{ cohorts.length === 0 ? (
										<span className="dbvc-ce-empty">
											{ __(
												'Assign at least one target (the canary) to a cohort.',
												'dbvc'
											) }
										</span>
									) : (
										<span>
											{ sprintf(
												/* translators: 1: cohort count, 2: target count */
												__(
													'%1$d cohort(s), %2$d target(s).',
													'dbvc'
												),
												cohorts.length,
												cohorts.reduce(
													( n, c ) => n + c.length,
													0
												)
											) }
										</span>
									) }
									<button
										type="button"
										className="button button-primary"
										disabled={
											! canCreate || busy === 'create'
										}
										onClick={ create }
									>
										{ busy === 'create'
											? __( 'Creating…', 'dbvc' )
											: __( 'Create rollout', 'dbvc' ) }
									</button>
								</div>
							</>
						) }
					</div>
				) }
				{ rollouts.length === 0 ? (
					<p className="dbvc-ce-empty">
						{ __(
							'No rollouts yet. Create one from a sealed release, or use wp dbvc agency rollout-create.',
							'dbvc'
						) }
					</p>
				) : (
					<table className="widefat striped">
						<thead>
							<tr>
								<th>{ __( 'Rollout', 'dbvc' ) }</th>
								<th>{ __( 'State', 'dbvc' ) }</th>
								<th>{ __( 'Progress', 'dbvc' ) }</th>
								<th className="num">
									{ __( 'Targets', 'dbvc' ) }
								</th>
							</tr>
						</thead>
						<tbody>
							{ rollouts.map( ( r ) => (
								<tr
									key={ r.rollout_uid }
									className={
										r.rollout_uid === selected
											? 'dbvc-ce-row--active'
											: undefined
									}
								>
									<td>
										<button
											type="button"
											className="dbvc-ce-linkbtn"
											onClick={ () =>
												setSelected( r.rollout_uid )
											}
										>
											{ r.rollout_uid }
										</button>
										<span className="dbvc-ce-muted">
											{ r.release_uid }
										</span>
									</td>
									<td>
										<Badge state={ r.state }>
											{ r.state }
										</Badge>
									</td>
									<td>
										{ sprintf(
											/* translators: 1: current cohort (1-based), 2: cohort count */
											__( 'Cohort %1$d of %2$d', 'dbvc' ),
											Math.min( r.cohort + 1, r.cohorts ),
											r.cohorts
										) }
									</td>
									<td className="num">{ r.targets }</td>
								</tr>
							) ) }
						</tbody>
					</table>
				) }
			</div>
			<div className="dbvc-tools-panel">
				{ ! rollout ? (
					<p className="dbvc-ce-empty">
						{ __(
							'Select a rollout to review its cohorts and outcomes.',
							'dbvc'
						) }
					</p>
				) : (
					<>
						<div className="dbvc-ce-panel__head">
							<h2>{ rollout.rollout_uid }</h2>
							<Badge state={ rollout.state }>
								{ rollout.state }
							</Badge>
						</div>
						<dl className="dbvc-ce-kv">
							<div>
								<dt>{ __( 'Release', 'dbvc' ) }</dt>
								<dd>
									<code>{ rollout.release_uid }</code>
								</dd>
							</div>
							<div>
								<dt>{ __( 'Source', 'dbvc' ) }</dt>
								<dd>
									<code>{ rollout.source }</code>
								</dd>
							</div>
							{ !! rollout.note && (
								<div>
									<dt>{ __( 'Note', 'dbvc' ) }</dt>
									<dd>{ rollout.note }</dd>
								</div>
							) }
							{ !! rollout.paused_reason && (
								<div>
									<dt>{ __( 'Paused', 'dbvc' ) }</dt>
									<dd>{ rollout.paused_reason }</dd>
								</div>
							) }
						</dl>
						<div className="dbvc-ce-actions">
							{ rollout.state === 'running' && (
								<button
									type="button"
									className="button button-primary"
									disabled={
										busy === `advance:${ selected }`
									}
									onClick={ advance }
								>
									{ __( 'Advance', 'dbvc' ) }
								</button>
							) }
							{ rollout.state === 'running' && (
								<button
									type="button"
									className="button"
									disabled={ busy === `pause:${ selected }` }
									onClick={ pause }
								>
									{ __( 'Pause', 'dbvc' ) }
								</button>
							) }
							{ rollout.state === 'paused' && (
								<button
									type="button"
									className="button button-primary"
									disabled={ busy === `resume:${ selected }` }
									onClick={ resume }
								>
									{ __( 'Resume', 'dbvc' ) }
								</button>
							) }
							{ [ 'running', 'paused', 'failed' ].includes(
								rollout.state
							) && (
								<button
									type="button"
									className="button button-link-delete"
									onClick={ () => setConfirmWithdraw( true ) }
								>
									{ __( 'Withdraw…', 'dbvc' ) }
								</button>
							) }
						</div>
						{ rollout.state === 'running' && (
							<p className="dbvc-ce-hint">
								{ __(
									'Advance is idempotent: it requests prepares, approves received receipts and reads outcomes. Targets execute on their own poll, so re-Advance as they report until the cohort verifies.',
									'dbvc'
								) }
							</p>
						) }
						{ cohortIndexes.map( ( ci ) => (
							<div key={ ci } className="dbvc-ce-cohort">
								<h3>
									{ cohortLabel( ci ) }
									{ ci === rollout.cohort &&
										rollout.state === 'running' && (
											<span className="dbvc-ce-muted">
												{ ' ' }
												{ __( '· current', 'dbvc' ) }
											</span>
										) }
								</h3>
								<table className="widefat striped">
									<thead>
										<tr>
											<th>{ __( 'Target', 'dbvc' ) }</th>
											<th>{ __( 'State', 'dbvc' ) }</th>
											<th>{ __( 'Outcome', 'dbvc' ) }</th>
											<th>
												{ __( 'Evidence', 'dbvc' ) }
											</th>
										</tr>
									</thead>
									<tbody>
										{ byCohort[ ci ].map( ( t ) => {
											const open =
												evidence[ t.approval_uid ] !==
												undefined;
											return (
												<Fragment
													key={
														t.target_environment_id
													}
												>
													<tr>
														<td>
															<code>
																{
																	t.target_environment_id
																}
															</code>
															{ t.detail ? (
																<span className="dbvc-ce-muted">
																	{ ' ' }
																	{ t.detail }
																</span>
															) : null }
														</td>
														<td>
															<Badge
																state={
																	t.state
																}
															>
																{ t.state }
															</Badge>
														</td>
														<td>
															{ t.outcome ? (
																<Badge
																	state={
																		t.outcome
																	}
																>
																	{
																		t.outcome
																	}
																</Badge>
															) : (
																<span className="dbvc-ce-muted">
																	—
																</span>
															) }
														</td>
														<td className="dbvc-ce-actions">
															{ t.approval_uid ? (
																<button
																	type="button"
																	className="button-link"
																	aria-expanded={
																		open
																	}
																	onClick={ () =>
																		toggleEvidence(
																			t.approval_uid
																		)
																	}
																>
																	{ open
																		? __(
																				'Hide receipt',
																				'dbvc'
																		  )
																		: __(
																				'Receipt',
																				'dbvc'
																		  ) }
																</button>
															) : (
																<span className="dbvc-ce-muted">
																	—
																</span>
															) }
															{ t.state ===
																'failed' &&
																[
																	'running',
																	'paused',
																].includes(
																	rollout.state
																) && (
																	<button
																		type="button"
																		className="button-link"
																		disabled={
																			busy ===
																			`retry:${ t.target_environment_id }`
																		}
																		onClick={ () =>
																			retry(
																				t.target_environment_id
																			)
																		}
																	>
																		{ __(
																			'Retry',
																			'dbvc'
																		) }
																	</button>
																) }
														</td>
													</tr>
													{ open && (
														<tr className="dbvc-ce-evidence">
															<td colSpan={ 4 }>
																<RolloutEvidence
																	payload={
																		evidence[
																			t
																				.approval_uid
																		]
																	}
																/>
															</td>
														</tr>
													) }
												</Fragment>
											);
										} ) }
									</tbody>
								</table>
							</div>
						) ) }
					</>
				) }
			</div>
			{ confirmWithdraw && rollout && (
				<Modal
					title={ __( 'Withdraw rollout', 'dbvc' ) }
					onClose={ () => setConfirmWithdraw( false ) }
				>
					<p>
						{ __(
							'Withdrawing closes this rollout. Targets already applied are not reverted — use a rollback for that.',
							'dbvc'
						) }
					</p>
					<div className="dbvc-ce-actions">
						<button
							type="button"
							className="button"
							onClick={ () => setConfirmWithdraw( false ) }
						>
							{ __( 'Cancel', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="button button-primary"
							disabled={ busy === `withdraw:${ selected }` }
							onClick={ withdraw }
						>
							{ __( 'Withdraw rollout', 'dbvc' ) }
						</button>
					</div>
				</Modal>
			) }
			{ pruning && (
				<Modal
					title={ __( 'Prune finished rollouts', 'dbvc' ) }
					onClose={ () => setPruning( false ) }
				>
					<p>
						{ __(
							'Delete finished rollouts (completed, withdrawn or failed) and their target rows once they are older than the window. Running and paused rollouts are never removed; applied targets are unaffected.',
							'dbvc'
						) }
					</p>
					<div className="dbvc-ce-field">
						<label htmlFor="dbvc-ce-rollout-prune-days">
							{ __( 'Older than (days)', 'dbvc' ) }
						</label>
						<input
							id="dbvc-ce-rollout-prune-days"
							type="number"
							min="0"
							value={ pruneDays }
							onChange={ ( e ) => {
								setPruneDays( e.target.value );
								setPruneInfo( null );
							} }
						/>
					</div>
					<p className="dbvc-ce-hint" aria-live="polite">
						{ pruneInfo
							? sprintf(
									/* translators: 1: count, 2: days */
									__(
										'%1$d finished rollout(s) older than %2$d day(s) would be removed.',
										'dbvc'
									),
									pruneInfo.prunable || 0,
									pruneInfo.older_than_days || 0
							  )
							: __(
									'Preview to see how many would be removed.',
									'dbvc'
							  ) }
					</p>
					<div className="dbvc-ce-actions">
						<button
							type="button"
							className="button"
							onClick={ () => previewPrune( pruneDays ) }
						>
							{ __( 'Preview', 'dbvc' ) }
						</button>
						<button
							type="button"
							className="button button-primary"
							disabled={
								busy === 'prune' ||
								! pruneInfo ||
								( pruneInfo.prunable || 0 ) === 0
							}
							onClick={ doPrune }
						>
							{ busy === 'prune'
								? __( 'Pruning…', 'dbvc' )
								: __( 'Prune', 'dbvc' ) }
						</button>
					</div>
				</Modal>
			) }
		</div>
	);
}

function RolloutEvidence( { payload } ) {
	if ( payload === null ) {
		return <p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>;
	}
	const receipt = payload.execution_receipt || null;
	const warnings = ( receipt && receipt.warnings ) || [];
	return (
		<div className="dbvc-ce-evidence__body">
			<dl className="dbvc-ce-kv">
				<div>
					<dt>{ __( 'Execution outcome', 'dbvc' ) }</dt>
					<dd>
						<Badge state={ payload.execution_outcome || 'unknown' }>
							{ payload.execution_outcome ||
								__( 'pending', 'dbvc' ) }
						</Badge>
					</dd>
				</div>
				<div>
					<dt>{ __( 'Operation', 'dbvc' ) }</dt>
					<dd>
						<code>{ payload.operation_id }</code>
					</dd>
				</div>
				<div>
					<dt>{ __( 'Executed', 'dbvc' ) }</dt>
					<dd>{ payload.executed_at || '—' }</dd>
				</div>
			</dl>
			<div className="dbvc-ce-evidence__renders">
				<h4>{ __( 'Rendering evidence', 'dbvc' ) }</h4>
				{ warnings.length === 0 ? (
					<p className="dbvc-ce-muted">
						{ receipt
							? __(
									'No render warnings reported for this target.',
									'dbvc'
							  )
							: __(
									'No execution receipt yet — the target has not reported.',
									'dbvc'
							  ) }
					</p>
				) : (
					<ul className="dbvc-ce-warnings">
						{ warnings.map( ( w, i ) => (
							<li key={ i }>{ w }</li>
						) ) }
					</ul>
				) }
			</div>
		</div>
	);
}

/* ---------- Subscriptions (client pair → domain picker) ---------- */

/**
 * Normalize a free-text token into a domain string: a bare CPT slug becomes
 * `wp.post:<slug>`; anything already containing `.` or `:` is used as typed.
 *
 * @param {string} token Raw token.
 * @return {string} Domain string.
 */
function toDomainToken( token ) {
	const t = String( token || '' ).trim();
	if ( t === '' ) {
		return '';
	}
	return t.indexOf( '.' ) === -1 && t.indexOf( ':' ) === -1
		? `wp.post:${ t }`
		: t;
}

// Hub Roles (Phase B): delegate the publisher / approver capabilities to a
// non-administrator from the page, over the manage_options-gated
// connected-admin/roles routes (wrapping RoleService). Administrators hold both
// caps via manage_options and are never listed.
function Roles( { notify, onChanged } ) {
	const [ data, setData ] = useState( null );
	const [ loading, setLoading ] = useState( true );
	const [ busy, setBusy ] = useState( '' );
	const [ form, setForm ] = useState( { user: '', role: 'publisher' } );

	const load = useCallback( async () => {
		setLoading( true );
		try {
			setData( await apiFetch( { path: 'connected-admin/roles' } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ notify ] );

	useEffect( () => {
		load();
	}, [ load ] );

	const change = async ( action, user, role ) => {
		setBusy( `${ action }:${ user }:${ role }` );
		try {
			await apiFetch( {
				path: 'connected-admin/roles',
				method: 'POST',
				data: { action, user: String( user ), role },
			} );
			notify(
				'success',
				action === 'grant'
					? sprintf(
							/* translators: 1: role name, 2: user reference */
							__( 'Granted %1$s to %2$s.', 'dbvc' ),
							role,
							user
					  )
					: sprintf(
							/* translators: 1: role name, 2: user reference */
							__( 'Revoked %1$s from %2$s.', 'dbvc' ),
							role,
							user
					  )
			);
			if ( action === 'grant' ) {
				setForm( ( prev ) => ( { ...prev, user: '' } ) );
			}
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const grant = ( event ) => {
		event.preventDefault();
		if ( ! form.user.trim() ) {
			notify(
				'error',
				__( 'Enter a user id, login, or email.', 'dbvc' )
			);
			return;
		}
		change( 'grant', form.user.trim(), form.role );
	};

	const rolePanel = ( heading, rows, role, empty ) => (
		<div className="dbvc-tools-panel" style={ { marginBottom: 12 } }>
			<div className="dbvc-ce-panel__head">
				<h3 style={ { margin: 0 } }>{ heading }</h3>
				<span className="dbvc-ce-asof">
					{ sprintf(
						/* translators: %d: number of delegate users */
						_n( '%d user', '%d users', rows.length, 'dbvc' ),
						rows.length
					) }
				</span>
			</div>
			{ rows.length === 0 && <p className="dbvc-ce-empty">{ empty }</p> }
			{ rows.length > 0 && (
				<table className="widefat striped">
					<thead>
						<tr>
							<th>{ __( 'User', 'dbvc' ) }</th>
							<th />
						</tr>
					</thead>
					<tbody>
						{ rows.map( ( row ) => (
							<tr key={ `${ role }:${ row.id }` }>
								<td>
									<code>{ row.login }</code>{ ' ' }
									<span className="dbvc-ce-asof">
										{ sprintf(
											/* translators: %d: user id */
											__( '#%d', 'dbvc' ),
											row.id
										) }
									</span>
								</td>
								<td>
									<button
										type="button"
										className="btn btn--small"
										aria-busy={
											busy ===
											`revoke:${ row.id }:${ role }`
										}
										onClick={ () =>
											change( 'revoke', row.id, role )
										}
									>
										{ __( 'Revoke', 'dbvc' ) }
									</button>
								</td>
							</tr>
						) ) }
					</tbody>
				</table>
			) }
		</div>
	);

	const initialLoading = loading && ! data;
	const publishers = ( data && data.publishers ) || [];
	const approvers = ( data && data.approvers ) || [];

	return (
		<div className="dbvc-ce-grid">
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Hub roles', 'dbvc' ) }</h2>
						<span className="dbvc-ce-asof">
							{ __( 'publisher / approver delegates', 'dbvc' ) }
						</span>
					</div>
					{ initialLoading && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ ! initialLoading && (
						<Fragment>
							{ rolePanel(
								__( 'Publishers', 'dbvc' ),
								publishers,
								'publisher',
								__(
									'No publisher delegates. Administrators publish via manage_options.',
									'dbvc'
								)
							) }
							{ rolePanel(
								__( 'Approvers', 'dbvc' ),
								approvers,
								'approver',
								__(
									'No approver delegates. Administrators approve via manage_options.',
									'dbvc'
								)
							) }
						</Fragment>
					) }
				</div>
			</div>
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Delegate a capability', 'dbvc' ) }</h2>
					</div>
					<p className="dbvc-ce-empty" style={ { paddingTop: 0 } }>
						{ __(
							'Grant publisher (framework authoring and distribution) or approver (review, approve, rollback) to a non-administrator. Administrators already hold both via manage_options.',
							'dbvc'
						) }
					</p>
					<form className="dbvc-ce-inv-form" onSubmit={ grant }>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-role-user">
								{ __( 'User (id, login, or email)', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-role-user"
								type="text"
								value={ form.user }
								onChange={ ( event ) =>
									setForm( {
										...form,
										user: event.target.value,
									} )
								}
							/>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-role-role">
								{ __( 'Role', 'dbvc' ) }
							</label>
							<select
								id="dbvc-ce-role-role"
								value={ form.role }
								onChange={ ( event ) =>
									setForm( {
										...form,
										role: event.target.value,
									} )
								}
							>
								<option value="publisher">
									{ __( 'Publisher', 'dbvc' ) }
								</option>
								<option value="approver">
									{ __( 'Approver', 'dbvc' ) }
								</option>
							</select>
						</div>
						<button
							type="submit"
							className="btn btn--primary"
							aria-busy={ busy.startsWith( 'grant:' ) }
						>
							{ __( 'Grant', 'dbvc' ) }
						</button>
					</form>
				</div>
			</div>
		</div>
	);
}

function Subscriptions( { notify, onChanged } ) {
	const [ environments, setEnvironments ] = useState( [] );
	const [ subs, setSubs ] = useState( null );
	const [ loading, setLoading ] = useState( true );
	const [ busy, setBusy ] = useState( '' );
	const [ form, setForm ] = useState( {
		source: '',
		target: '',
		domains: {
			'bricks.global_class': false,
			'bricks.variable': false,
			'wp.service': false,
		},
		extra: '',
	} );

	const load = useCallback( async () => {
		setLoading( true );
		try {
			const [ envs, list ] = await Promise.all( [
				apiFetch( { path: 'agency/environments?limit=200' } ),
				apiFetch( { path: 'agency/subscriptions?limit=200' } ),
			] );
			setEnvironments( envs.environments || [] );
			setSubs(
				( list.subscriptions || [] ).filter(
					( s ) => s.type === 'client'
				)
			);
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ notify ] );

	useEffect( () => {
		load();
	}, [ load ] );

	const enabledEnvironments = useMemo(
		() => environments.filter( ( e ) => e.status !== 'revoked' ),
		[ environments ]
	);

	const sourceEnv = useMemo(
		() =>
			environments.find( ( e ) => e.environment_id === form.source ) ||
			null,
		[ environments, form.source ]
	);

	// A client subscription stays within one agency + client, so only same-scope
	// environments (never the source itself) are valid targets.
	const targetEnvironments = useMemo( () => {
		if ( ! sourceEnv ) {
			return enabledEnvironments;
		}
		return enabledEnvironments.filter(
			( e ) =>
				e.environment_id !== sourceEnv.environment_id &&
				e.agency_id === sourceEnv.agency_id &&
				e.client_id === sourceEnv.client_id
		);
	}, [ enabledEnvironments, sourceEnv ] );

	const chosenDomains = useMemo( () => {
		const base = Object.keys( form.domains ).filter(
			( d ) => form.domains[ d ]
		);
		const extra = form.extra
			.split( /[\s,]+/ )
			.map( toDomainToken )
			.filter( Boolean );
		return Array.from( new Set( [ ...base, ...extra ] ) );
	}, [ form ] );

	const submit = async ( event ) => {
		event.preventDefault();
		if ( ! form.source || ! form.target ) {
			notify( 'error', __( 'Choose a source and a target.', 'dbvc' ) );
			return;
		}
		if ( form.source === form.target ) {
			notify(
				'error',
				__( 'Source and target must be different.', 'dbvc' )
			);
			return;
		}
		if ( chosenDomains.length === 0 ) {
			notify(
				'error',
				__(
					'Choose at least one domain (a base domain or a wp.post:<type>).',
					'dbvc'
				)
			);
			return;
		}
		setBusy( 'subscribe' );
		try {
			const result = await apiFetch( {
				path: 'agency/subscribe',
				method: 'POST',
				data: {
					source: form.source,
					target: form.target,
					domains: chosenDomains.join( ',' ),
				},
			} );
			const outcomes = result.domains || {};
			const created = Object.values( outcomes ).filter(
				( v ) => v === 'created'
			).length;
			const existed = Object.values( outcomes ).filter(
				( v ) => v === 'exists'
			).length;
			notify(
				'success',
				sprintf(
					/* translators: 1: created count, 2: already-existing count */
					__(
						'%1$d domain(s) subscribed, %2$d already present.',
						'dbvc'
					),
					created,
					existed
				)
			);
			setForm( { ...form, extra: '' } );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const toggle = async ( row ) => {
		setBusy( `toggle:${ row.subscription_id }` );
		try {
			await apiFetch( {
				path: 'agency/enable-subscription',
				method: 'POST',
				data: {
					id: row.subscription_id,
					enabled: row.enabled !== 'yes',
				},
			} );
			await load();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	// Group client rows by source→target pair for a readable list.
	const pairs = useMemo( () => {
		const groups = {};
		( subs || [] ).forEach( ( row ) => {
			const key = `${ row.source }→${ row.target }`;
			groups[ key ] = groups[ key ] || {
				key,
				source: row.source,
				target: row.target,
				client_id: row.client_id,
				rows: [],
			};
			groups[ key ].rows.push( row );
		} );
		return Object.values( groups );
	}, [ subs ] );

	const initialLoading = loading && ! subs;

	return (
		<div className="dbvc-ce-grid">
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Client subscriptions', 'dbvc' ) }</h2>
						<span className="dbvc-ce-asof">
							{ __( 'source → target, per domain', 'dbvc' ) }
						</span>
					</div>
					{ initialLoading && (
						<p className="dbvc-ce-loading">
							{ __( 'Loading…', 'dbvc' ) }
						</p>
					) }
					{ ! initialLoading && pairs.length === 0 && (
						<p className="dbvc-ce-empty">
							{ __(
								'No client subscriptions yet. Subscribe a source→target pair to a set of domains to route its observations.',
								'dbvc'
							) }
						</p>
					) }
					{ ! initialLoading &&
						pairs.map( ( pair ) => (
							<div
								key={ pair.key }
								className="dbvc-tools-panel"
								style={ { marginBottom: 12 } }
							>
								<div className="dbvc-ce-panel__head">
									<h3 style={ { margin: 0 } }>
										{ pair.source } → { pair.target }
									</h3>
									<span className="dbvc-ce-asof">
										{ sprintf(
											/* translators: %s: client id */
											__( 'client %s', 'dbvc' ),
											pair.client_id
										) }
									</span>
								</div>
								<table className="widefat striped">
									<thead>
										<tr>
											<th>{ __( 'Domain', 'dbvc' ) }</th>
											<th>{ __( 'Enabled', 'dbvc' ) }</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{ pair.rows.map( ( row ) => (
											<tr key={ row.subscription_id }>
												<td>
													<code>{ row.domain }</code>
												</td>
												<td>
													<Badge
														state={
															row.enabled ===
															'yes'
																? 'ready'
																: 'held'
														}
													>
														{ row.enabled === 'yes'
															? __(
																	'enabled',
																	'dbvc'
															  )
															: __(
																	'disabled',
																	'dbvc'
															  ) }
													</Badge>
												</td>
												<td>
													<button
														type="button"
														className="btn btn--small"
														aria-busy={
															busy ===
															`toggle:${ row.subscription_id }`
														}
														onClick={ () =>
															toggle( row )
														}
													>
														{ row.enabled === 'yes'
															? __(
																	'Disable',
																	'dbvc'
															  )
															: __(
																	'Enable',
																	'dbvc'
															  ) }
													</button>
												</td>
											</tr>
										) ) }
									</tbody>
								</table>
							</div>
						) ) }
				</div>
			</div>
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Subscribe a pair', 'dbvc' ) }</h2>
					</div>
					<p className="dbvc-ce-empty" style={ { paddingTop: 0 } }>
						{ __(
							'Choose which domains a source→target pair syncs. Both environments must be enrolled in the same agency and client.',
							'dbvc'
						) }
					</p>
					<form className="dbvc-ce-inv-form" onSubmit={ submit }>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-sub-source">
								{ __( 'Source', 'dbvc' ) }
							</label>
							<select
								id="dbvc-ce-sub-source"
								required
								value={ form.source }
								onChange={ ( e ) =>
									setForm( {
										...form,
										source: e.target.value,
										target: '',
									} )
								}
							>
								<option value="">
									{ __( '— choose —', 'dbvc' ) }
								</option>
								{ enabledEnvironments.map( ( e ) => (
									<option
										key={ e.environment_id }
										value={ e.environment_id }
									>
										{ e.environment_id }
									</option>
								) ) }
							</select>
						</div>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-sub-target">
								{ __( 'Target', 'dbvc' ) }
							</label>
							<select
								id="dbvc-ce-sub-target"
								required
								value={ form.target }
								disabled={ ! form.source }
								onChange={ ( e ) =>
									setForm( {
										...form,
										target: e.target.value,
									} )
								}
							>
								<option value="">
									{ __( '— choose —', 'dbvc' ) }
								</option>
								{ targetEnvironments.map( ( e ) => (
									<option
										key={ e.environment_id }
										value={ e.environment_id }
									>
										{ e.environment_id }
									</option>
								) ) }
							</select>
						</div>
						<fieldset
							className="dbvc-ce-field"
							style={ { border: 0, margin: 0, padding: 0 } }
						>
							<legend style={ { padding: 0 } }>
								{ __( 'Domains', 'dbvc' ) }
							</legend>
							{ Object.keys( form.domains ).map( ( d ) => {
								const cid = `dbvc-ce-sub-dom-${ d.replace(
									/[^a-z0-9]+/gi,
									'-'
								) }`;
								return (
									<label
										key={ d }
										htmlFor={ cid }
										style={ {
											display: 'block',
											fontWeight: 'normal',
										} }
									>
										<input
											id={ cid }
											type="checkbox"
											checked={ form.domains[ d ] }
											onChange={ ( e ) =>
												setForm( {
													...form,
													domains: {
														...form.domains,
														[ d ]: e.target.checked,
													},
												} )
											}
										/>{ ' ' }
										<code>{ d }</code>
									</label>
								);
							} ) }
						</fieldset>
						<div className="dbvc-ce-field">
							<label htmlFor="dbvc-ce-sub-extra">
								{ __( 'Custom post types', 'dbvc' ) }
							</label>
							<input
								id="dbvc-ce-sub-extra"
								type="text"
								placeholder={ __(
									'portfolio, wp.post:case_study',
									'dbvc'
								) }
								value={ form.extra }
								onChange={ ( e ) =>
									setForm( {
										...form,
										extra: e.target.value,
									} )
								}
							/>
							<p className="description">
								{ __(
									'A bare slug becomes wp.post:<slug>; commas or spaces separate several. The target connector only observes a type it has opted in.',
									'dbvc'
								) }
							</p>
						</div>
						{ chosenDomains.length > 0 && (
							<p className="description">
								{ sprintf(
									/* translators: %s: comma-separated domain list */
									__( 'Will subscribe: %s', 'dbvc' ),
									chosenDomains.join( ', ' )
								) }
							</p>
						) }
						<button
							type="submit"
							className="btn btn--primary"
							aria-busy={ busy === 'subscribe' }
						>
							{ __( 'Subscribe', 'dbvc' ) }
						</button>
					</form>
				</div>
			</div>
		</div>
	);
}
/* ---------- App ---------- */

// Fleet rollup states -> a Badge state token (for tone) + a plain-language label.
const FLEET_STATE_BADGE = {
	in_sync: 'synchronized',
	update_available: 'behind_version',
	protected: 'approved',
	needs_review: 'needs_rebase_review',
	awaiting_state: 'stale',
	not_reporting: 'offline',
};

function fleetStateLabel( state ) {
	switch ( state ) {
		case 'in_sync':
			return __( 'In sync', 'dbvc' );
		case 'update_available':
			return __( 'Update available', 'dbvc' );
		case 'protected':
			return __( 'Client customization', 'dbvc' );
		case 'needs_review':
			return __( 'Needs review', 'dbvc' );
		case 'awaiting_state':
			return __( 'Live · awaiting report', 'dbvc' );
		case 'not_reporting':
			return __( 'Not reporting', 'dbvc' );
		default:
			return state;
	}
}

// Framework version cell: adopted, "adopted → desired" when behind, or — when
// the site has no framework subscription. Kept flat to avoid nested ternaries.
function frameworkVersionCell( framework ) {
	if ( ! framework ) {
		return <span className="subtle">—</span>;
	}
	const adopted = framework.adopted_version || '—';
	if ( ! framework.behind ) {
		return adopted;
	}
	return (
		<>
			{ adopted }{ ' ' }
			<span className="subtle">
				→ { framework.desired_version || '—' }
			</span>
		</>
	);
}

/**
 * Hub Fleet dashboard: a read-only, per-site rollup of the whole fleet — summary
 * tiles plus one row per enrolled client site with its framework version,
 * composed status, protected (locked) client work and last contact. Composed
 * from agency/fleet; visibility only (the push/resolve actions live on Compare
 * and Framework, and light up with the publish→rollout slice).
 *
 * @param {Object}   props
 * @param {Function} props.notify
 * @param {Function} props.onCompare Open Compare with this site as the source.
 */
function Fleet( { notify, onCompare } ) {
	const [ data, setData ] = useState( null );
	const [ loading, setLoading ] = useState( true );
	const [ segments, setSegments ] = useState( [] );
	const [ segment, setSegment ] = useState( '' );

	const load = useCallback( async () => {
		setLoading( true );
		try {
			const path =
				'agency/fleet' +
				( segment
					? `?segment=${ encodeURIComponent( segment ) }`
					: '' );
			setData( await apiFetch( { path } ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ notify, segment ] );

	useEffect( () => {
		let active = true;
		apiFetch( { path: 'agency/segments' } )
			.then( ( res ) => {
				if ( active ) {
					setSegments( res.segments || [] );
				}
			} )
			.catch( () => {} );
		return () => {
			active = false;
		};
	}, [] );

	useEffect( () => {
		load();
	}, [ load ] );

	const summary = data?.summary || {};
	const sites = data?.sites || [];

	return (
		<div className="dbvc-ce">
			<div className="dbvc-ce-panel__head">
				<h2>{ __( 'Fleet', 'dbvc' ) }</h2>
				<span className="spacer" />
				<label
					className="screen-reader-text"
					htmlFor="dbvc-ce-fleet-segment"
				>
					{ __( 'Filter by segment', 'dbvc' ) }
				</label>
				<select
					id="dbvc-ce-fleet-segment"
					value={ segment }
					onChange={ ( e ) => setSegment( e.target.value ) }
				>
					<option value="">{ __( 'All segments', 'dbvc' ) }</option>
					{ segments.map( ( s ) => (
						<option key={ s.tag } value={ s.tag }>
							{ s.tag } ({ s.environments })
						</option>
					) ) }
				</select>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ load }
					disabled={ loading }
				>
					{ __( 'Refresh', 'dbvc' ) }
				</button>
			</div>
			<p className="description">
				{ __(
					'Every connected client site at a glance — which are current with the framework, which carry protected client work, and which need attention.',
					'dbvc'
				) }
			</p>

			<div className="dbvc-ce-stats">
				<StatCard
					label={ __( 'Client sites', 'dbvc' ) }
					value={ summary.sites || 0 }
				/>
				<StatCard
					label={ __( 'In sync', 'dbvc' ) }
					value={ summary.in_sync || 0 }
				/>
				<StatCard
					label={ __( 'Update available', 'dbvc' ) }
					value={ summary.update_available || 0 }
				/>
				<StatCard
					label={ __( 'Protected customizations', 'dbvc' ) }
					value={ summary.protected || 0 }
				/>
				<StatCard
					label={ __( 'Needs review', 'dbvc' ) }
					value={ summary.needs_review || 0 }
				/>
				<StatCard
					label={ __( 'Awaiting report', 'dbvc' ) }
					value={ summary.awaiting_state || 0 }
				/>
				<StatCard
					label={ __( 'Not reporting', 'dbvc' ) }
					value={ summary.not_reporting || 0 }
				/>
			</div>

			{ loading && ! data && (
				<p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>
			) }
			{ data && sites.length === 0 && (
				<p className="dbvc-ce-empty">
					{ __( 'No enrolled client sites yet.', 'dbvc' ) }
				</p>
			) }
			{ sites.length > 0 && (
				<div className="dbvc-tools-panel">
					<div className="tablewrap">
						<table className="widefat striped">
							<thead>
								<tr>
									<th>{ __( 'Client site', 'dbvc' ) }</th>
									<th>
										{ __( 'Framework version', 'dbvc' ) }
									</th>
									<th>
										{ __( 'Status', 'dbvc' ) }{ ' ' }
										<span
											className="tech"
											title="framework + environment comparison state"
										>
											ⓘ
										</span>
									</th>
									<th>
										{ __(
											'Client customizations',
											'dbvc'
										) }
									</th>
									<th>{ __( 'Last reported', 'dbvc' ) }</th>
									<th></th>
								</tr>
							</thead>
							<tbody>
								{ sites.map( ( site ) => (
									<tr key={ site.environment_id }>
										<td>
											<b>
												{ site.label ||
													site.environment_id }
											</b>
											<div className="subtle">
												<code>
													{ site.environment_id }
												</code>{ ' ' }
												· { site.client_id }
											</div>
											{ ( site.tags || [] ).length >
												0 && (
												<span className="dbvc-ce-tagchips">
													{ site.tags.map(
														( tag ) => (
															<span
																className="dbvc-ce-tag"
																key={ tag }
															>
																{ tag }
															</span>
														)
													) }
												</span>
											) }
										</td>
										<td>
											{ frameworkVersionCell(
												site.framework
											) }
										</td>
										<td>
											<Badge
												state={
													FLEET_STATE_BADGE[
														site.state
													] || 'unknown'
												}
											>
												{ fleetStateLabel(
													site.state
												) }
											</Badge>
										</td>
										<td>
											{ site.locked > 0 ? (
												<>
													{ sprintf(
														/* translators: %d: number of locked (approved-override) objects */
														_n(
															'%d locked',
															'%d locked',
															site.locked,
															'dbvc'
														),
														site.locked
													) }
													{ site.needs_rebase_review >
														0 && (
														<span className="subtle">
															{ ' ' }
															·{ ' ' }
															{ sprintf(
																/* translators: %d: number of overrides needing rebase review */
																__(
																	'%d need review',
																	'dbvc'
																),
																site.needs_rebase_review
															) }
														</span>
													) }
												</>
											) : (
												<span className="subtle">
													—
												</span>
											) }
										</td>
										<td>
											<span
												title={ absoluteTime(
													seenAt( site )
												) }
											>
												{ relative( seenAt( site ) ) }
											</span>
											{ ! site.fresh && site.live && (
												<span
													className="subtle"
													title={ absoluteTime(
														site.last_inbox_poll_at
													) }
												>
													{ ' ' }
													·{ ' ' }
													{ sprintf(
														/* translators: %s: relative time of the site's last inbox poll */
														__(
															'alive · checked %s',
															'dbvc'
														),
														relative(
															site.last_inbox_poll_at
														)
													) }
												</span>
											) }
											{ ! site.fresh && ! site.live && (
												<span className="subtle">
													{ ' ' }
													·{ ' ' }
													{ __(
														'not reporting',
														'dbvc'
													) }
												</span>
											) }
										</td>
										<td className="dbvc-ce-actions">
											<button
												type="button"
												className="btn btn--small btn--ghost"
												onClick={ () =>
													onCompare(
														site.environment_id
													)
												}
											>
												{ __( 'Compare', 'dbvc' ) }
											</button>
										</td>
									</tr>
								) ) }
							</tbody>
						</table>
					</div>
				</div>
			) }
			{ data && (
				<p className="dbvc-ce-empty" style={ { paddingBottom: 0 } }>
					{ data.note }
				</p>
			) }
		</div>
	);
}

// Plain-language labels for the publish flow (technical terms stay in the API).
const PLAN_ACTION_BADGE = {
	create: 'create',
	replace: 'behind_version',
	skip_override: 'approved',
	up_to_date: 'synchronized',
	blocked: 'offline',
	attention: 'needs_rebase_review',
};

function planActionLabel( action ) {
	switch ( action ) {
		case 'create':
			return __( 'New object', 'dbvc' );
		case 'replace':
			return __( 'Update', 'dbvc' );
		case 'skip_override':
			return __( 'Kept (locked)', 'dbvc' );
		case 'up_to_date':
			return __( 'In sync', 'dbvc' );
		case 'blocked':
			return __( 'Not reporting', 'dbvc' );
		default:
			return __( 'Needs attention', 'dbvc' );
	}
}

const CAMPAIGN_STATE_BADGE = {
	running: 'preparing',
	paused: 'needs_rebase_review',
	completed: 'synchronized',
	failed: 'offline',
	withdrawn: 'unknown',
};

function campaignStateLabel( state ) {
	switch ( state ) {
		case 'running':
			return __( 'In progress', 'dbvc' );
		case 'paused':
			return __( 'Paused', 'dbvc' );
		case 'completed':
			return __( 'Complete', 'dbvc' );
		case 'failed':
			return __( 'Failed', 'dbvc' );
		case 'withdrawn':
			return __( 'Withdrawn', 'dbvc' );
		default:
			return state;
	}
}

const CAMPAIGN_TARGET_BADGE = {
	pending: 'unknown',
	release_open: 'preparing',
	awaiting_payloads: 'preparing',
	rollout_running: 'preparing',
	succeeded: 'synchronized',
	skipped: 'approved',
	failed: 'offline',
};

function campaignTargetLabel( state ) {
	switch ( state ) {
		case 'pending':
			return __( 'Queued', 'dbvc' );
		case 'release_open':
		case 'awaiting_payloads':
			return __( 'Preparing', 'dbvc' );
		case 'rollout_running':
			return __( 'Applying', 'dbvc' );
		case 'succeeded':
			return __( 'Done', 'dbvc' );
		case 'skipped':
			return __( 'Skipped', 'dbvc' );
		case 'failed':
			return __( 'Failed', 'dbvc' );
		default:
			return state;
	}
}

const PUBLISH_STEPS = [
	{ n: 1, label: __( 'What changed', 'dbvc' ) },
	{ n: 2, label: __( 'Who gets it', 'dbvc' ) },
	{ n: 3, label: __( 'Impact preview', 'dbvc' ) },
	{ n: 4, label: __( 'Review & push', 'dbvc' ) },
];

/**
 * Hub "Publish to fleet" wizard: pick a published framework version's objects,
 * choose the fleet (all at once or staged canary-first), preview the impact via
 * agency/framework-plan (approved client work is kept, never overwritten), then
 * push through agency/framework-rollout-start and watch the campaign. Wires the
 * publish→plan→rollout endpoints; it applies nothing until the operator pushes.
 *
 * @param {Object}   props
 * @param {Function} props.notify
 * @param {Function} props.onChanged
 */
function Publish( { notify, onChanged } ) {
	const [ step, setStep ] = useState( 1 );
	const [ definitions, setDefinitions ] = useState( [] );
	const [ selected, setSelected ] = useState( {} );
	const [ loading, setLoading ] = useState( true );
	const [ plan, setPlan ] = useState( null );
	const [ staged, setStaged ] = useState( false );
	const [ cohortOf, setCohortOf ] = useState( {} );
	const [ segment, setSegment ] = useState( '' );
	const [ segments, setSegments ] = useState( [] );
	const [ campaignUid, setCampaignUid ] = useState( '' );
	const [ campaign, setCampaign ] = useState( null );
	const [ busy, setBusy ] = useState( '' );

	useEffect( () => {
		let active = true;
		apiFetch( { path: 'agency/segments' } )
			.then( ( res ) => {
				if ( active ) {
					setSegments( res.segments || [] );
				}
			} )
			.catch( () => {} );
		return () => {
			active = false;
		};
	}, [] );

	const loadDefinitions = useCallback( async () => {
		setLoading( true );
		try {
			const res = await apiFetch( {
				path: 'agency/definitions?limit=200',
			} );
			setDefinitions(
				( res.definitions || [] ).filter(
					( def ) => def.desired === 'yes'
				)
			);
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ notify ] );

	useEffect( () => {
		loadDefinitions();
	}, [ loadDefinitions ] );

	const selectedUids = Object.keys( selected ).filter(
		( uid ) => selected[ uid ]
	);

	const run = async ( key, path, data, message, onOk ) => {
		setBusy( key );
		try {
			const res = await apiFetch( { path, method: 'POST', data } );
			notify( 'success', message( res ) );
			if ( onOk ) {
				onOk( res );
			}
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const loadPlan = async () => {
		setBusy( 'plan' );
		try {
			const res = await apiFetch( {
				path:
					`agency/framework-plan?definitions=${ encodeURIComponent(
						selectedUids.join( ',' )
					) }` +
					( segment
						? `&segment=${ encodeURIComponent( segment ) }`
						: '' ),
			} );
			setPlan( res );
			setStep( 3 );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const orderedCohorts = () => {
		const targets = plan?.targets || [];
		const byIndex = {};
		targets.forEach( ( target ) => {
			const idx = Number( cohortOf[ target.environment_id ] || 0 );
			byIndex[ idx ] = byIndex[ idx ] || [];
			byIndex[ idx ].push( target.environment_id );
		} );
		return Object.keys( byIndex )
			.map( Number )
			.sort( ( a, b ) => a - b )
			.map( ( i ) => byIndex[ i ] );
	};

	const push = () => {
		const data = { definitions: selectedUids.join( ',' ) };
		if ( staged ) {
			data.cohorts = JSON.stringify( orderedCohorts() );
		} else if ( segment ) {
			data.segment = segment;
		}
		run(
			'push',
			'agency/framework-rollout-start',
			data,
			( res ) =>
				sprintf(
					/* translators: %d: number of target sites */
					_n(
						'Publishing to %d site…',
						'Publishing to %d sites…',
						res.summary?.targets || 0,
						'dbvc'
					),
					res.summary?.targets || 0
				),
			( res ) => {
				setCampaignUid( res.campaign_uid );
				setCampaign( res );
				setStep( 5 );
			}
		);
	};

	const loadCampaign = async () => {
		if ( ! campaignUid ) {
			return;
		}
		try {
			setCampaign(
				await apiFetch( {
					path: `agency/framework-rollout?campaign=${ encodeURIComponent(
						campaignUid
					) }`,
				} )
			);
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	const campaignAction = ( key, path, data, message ) =>
		run( key, path, { campaign: campaignUid, ...data }, message, () =>
			loadCampaign()
		);

	const summary = plan?.summary || {};
	const restart = () => {
		setStep( 1 );
		setSelected( {} );
		setPlan( null );
		setStaged( false );
		setCohortOf( {} );
		setCampaignUid( '' );
		setCampaign( null );
		loadDefinitions();
	};

	return (
		<div className="dbvc-ce">
			<div className="dbvc-ce-panel__head">
				<h2>{ __( 'Publish to fleet', 'dbvc' ) }</h2>
				{ step === 5 && (
					<button
						type="button"
						className="btn btn--small btn--ghost"
						onClick={ restart }
					>
						{ __( 'New publish', 'dbvc' ) }
					</button>
				) }
			</div>
			<p className="description">
				{ __(
					'Push an official framework version to every connected site under this agency in one pass. Approved client customizations are kept and flagged for review — never overwritten.',
					'dbvc'
				) }
			</p>

			{ step < 5 && (
				<ol
					className="dbvc-ce-steps"
					aria-label={ __( 'Steps', 'dbvc' ) }
				>
					{ PUBLISH_STEPS.map( ( item ) => (
						<li
							key={ item.n }
							aria-current={
								step === item.n ? 'step' : undefined
							}
							className={ publishStepClass( step, item.n ) }
						>
							<span className="num">{ item.n }</span>
							{ item.label }
						</li>
					) ) }
				</ol>
			) }

			{ loading && step === 1 && (
				<p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>
			) }

			{ step === 1 && ! loading && (
				<PublishStepObjects
					definitions={ definitions }
					selected={ selected }
					setSelected={ setSelected }
					onNext={ () => setStep( 2 ) }
				/>
			) }

			{ step === 2 && (
				<PublishStepAudience
					staged={ staged }
					setStaged={ setStaged }
					segment={ segment }
					setSegment={ setSegment }
					segments={ segments }
					onBack={ () => setStep( 1 ) }
					onNext={ loadPlan }
					busy={ busy }
				/>
			) }

			{ step === 3 && plan && (
				<PublishStepImpact
					plan={ plan }
					summary={ summary }
					staged={ staged }
					cohortOf={ cohortOf }
					setCohortOf={ setCohortOf }
					onBack={ () => setStep( 2 ) }
					onNext={ () => setStep( 4 ) }
				/>
			) }

			{ step === 4 && plan && (
				<PublishStepReview
					summary={ summary }
					busy={ busy }
					onBack={ () => setStep( 3 ) }
					onPush={ push }
				/>
			) }

			{ step === 5 && (
				<PublishProgress
					campaign={ campaign }
					busy={ busy }
					onReload={ loadCampaign }
					onAdvance={ () =>
						campaignAction(
							'advance',
							'agency/framework-rollout-advance',
							{},
							() => __( 'Advanced.', 'dbvc' )
						)
					}
					onResume={ () =>
						campaignAction(
							'resume',
							'agency/framework-rollout-resume',
							{},
							() => __( 'Resumed.', 'dbvc' )
						)
					}
					onRetry={ ( target ) =>
						campaignAction(
							`retry:${ target }`,
							'agency/framework-rollout-retry',
							{ target },
							() =>
								sprintf(
									/* translators: %s: target environment id */
									__( 'Target %s reset to queued.', 'dbvc' ),
									target
								)
						)
					}
					onWithdraw={ () =>
						campaignAction(
							'withdraw',
							'agency/framework-rollout-withdraw',
							{},
							() => __( 'Campaign withdrawn.', 'dbvc' )
						)
					}
				/>
			) }
		</div>
	);
}

function publishStepClass( step, n ) {
	if ( step === n ) {
		return 'is-active';
	}
	return step > n ? 'is-done' : '';
}

function PublishStepObjects( { definitions, selected, setSelected, onNext } ) {
	const toggle = ( uid ) =>
		setSelected( { ...selected, [ uid ]: ! selected[ uid ] } );
	const count = Object.keys( selected ).filter(
		( uid ) => selected[ uid ]
	).length;
	return (
		<div className="dbvc-tools-panel">
			<h3>{ __( 'What changed', 'dbvc' ) }</h3>
			<p className="sub">
				{ __(
					'Pick the framework objects to include. Only versions marked desired are shown; new objects are created on sites that lack them.',
					'dbvc'
				) }
			</p>
			{ definitions.length === 0 && (
				<p className="dbvc-ce-empty">
					{ __(
						'No framework version is marked desired yet. Publish and desire one on the Framework tab first.',
						'dbvc'
					) }
				</p>
			) }
			{ definitions.map( ( def ) => (
				<label
					className="dbvc-ce-objrow"
					key={ def.definition_uid }
					htmlFor={ `dbvc-pub-obj-${ def.definition_uid }` }
				>
					<input
						id={ `dbvc-pub-obj-${ def.definition_uid }` }
						type="checkbox"
						checked={ !! selected[ def.definition_uid ] }
						onChange={ () => toggle( def.definition_uid ) }
					/>
					<b>{ def.definition_uid }</b>
					<small>
						{ def.domain } · v{ def.version } · { def.profile }
					</small>
				</label>
			) ) }
			<div className="dbvc-ce-wizfoot">
				<span className="spacer" />
				<button
					type="button"
					className="btn btn--primary"
					disabled={ count === 0 }
					onClick={ onNext }
				>
					{ __( 'Continue', 'dbvc' ) } →
				</button>
			</div>
		</div>
	);
}

function PublishStepAudience( {
	staged,
	setStaged,
	segment,
	setSegment,
	segments,
	onBack,
	onNext,
	busy,
} ) {
	const bySegment = ! staged && segment !== '';
	return (
		<div className="dbvc-tools-panel">
			<h3>{ __( 'Who gets it', 'dbvc' ) }</h3>
			<p className="sub">
				{ __(
					'The push reaches subscribing sites under this agency. Choose whether to send it all at once, by segment, or in stages.',
					'dbvc'
				) }
			</p>
			<label className="dbvc-ce-aud" htmlFor="dbvc-pub-aud-all">
				<input
					id="dbvc-pub-aud-all"
					type="radio"
					name="dbvc-aud"
					checked={ ! staged && ! bySegment }
					onChange={ () => {
						setStaged( false );
						setSegment( '' );
					} }
				/>
				<b>{ __( 'All sites at once', 'dbvc' ) }</b>
				<small>
					{ __( 'One cohort — every subscriber together.', 'dbvc' ) }
				</small>
			</label>
			<label className="dbvc-ce-aud" htmlFor="dbvc-pub-aud-segment">
				<input
					id="dbvc-pub-aud-segment"
					type="radio"
					name="dbvc-aud"
					checked={ bySegment }
					disabled={ segments.length === 0 }
					onChange={ () => {
						setStaged( false );
						setSegment( segments[ 0 ] ? segments[ 0 ].tag : '' );
					} }
				/>
				<b>{ __( 'By segment', 'dbvc' ) }</b>
				<small>
					{ segments.length === 0
						? __(
								'No segments yet — tag sites on the Environments tab.',
								'dbvc'
						  )
						: __(
								'Every site carrying a tag, across clients.',
								'dbvc'
						  ) }
				</small>
				{ bySegment && (
					<select
						value={ segment }
						onChange={ ( e ) => setSegment( e.target.value ) }
						style={ { marginLeft: 22, marginTop: 4 } }
					>
						{ segments.map( ( s ) => (
							<option key={ s.tag } value={ s.tag }>
								{ s.tag } ({ s.environments })
							</option>
						) ) }
					</select>
				) }
			</label>
			<label className="dbvc-ce-aud" htmlFor="dbvc-pub-aud-staged">
				<input
					id="dbvc-pub-aud-staged"
					type="radio"
					name="dbvc-aud"
					checked={ staged }
					onChange={ () => {
						setStaged( true );
						setSegment( '' );
					} }
				/>
				<b>{ __( 'Staged rollout (canary first)', 'dbvc' ) }</b>
				<small>
					{ __(
						'Assign sites to ordered cohorts on the next step; the fleet pauses if a cohort fails.',
						'dbvc'
					) }
				</small>
			</label>
			<div className="dbvc-ce-wizfoot">
				<button
					type="button"
					className="btn btn--ghost"
					onClick={ onBack }
				>
					← { __( 'Back', 'dbvc' ) }
				</button>
				<span className="spacer" />
				<button
					type="button"
					className="btn btn--primary"
					disabled={ busy === 'plan' }
					onClick={ onNext }
				>
					{ busy === 'plan'
						? __( 'Checking…', 'dbvc' )
						: __( 'Preview impact', 'dbvc' ) }{ ' ' }
					→
				</button>
			</div>
		</div>
	);
}

function PublishStepImpact( {
	plan,
	summary,
	staged,
	cohortOf,
	setCohortOf,
	onBack,
	onNext,
} ) {
	const targets = plan.targets || [];
	return (
		<div className="dbvc-tools-panel">
			<h3>{ __( 'Impact preview', 'dbvc' ) }</h3>
			<p className="sub">
				{ __(
					'A dry run across the targeted sites — nothing is applied yet.',
					'dbvc'
				) }
			</p>
			<div className="dbvc-ce-stats">
				<StatCard
					label={ __( 'Sites', 'dbvc' ) }
					value={ summary.targets || 0 }
				/>
				<StatCard
					label={ __( 'Updates', 'dbvc' ) }
					value={ summary.replace || 0 }
				/>
				<StatCard
					label={ __( 'New objects', 'dbvc' ) }
					value={ summary.create || 0 }
				/>
				<StatCard
					label={ __( 'Kept (locked)', 'dbvc' ) }
					value={ summary.skip_override || 0 }
				/>
			</div>
			{ ( summary.skip_override || 0 ) > 0 && (
				<div className="dbvc-inline-notice">
					<p>
						🛡{ ' ' }
						{ sprintf(
							/* translators: %d: number of protected objects */
							_n(
								'%d site keeps a protected client customization; its version stays as-is and is flagged Needs review. It will not be overwritten by this push.',
								'%d sites keep a protected client customization; their versions stay as-is and are flagged Needs review. They will not be overwritten by this push.',
								summary.skip_override || 0,
								'dbvc'
							),
							summary.skip_override || 0
						) }
					</p>
				</div>
			) }
			<div className="tablewrap">
				<table className="widefat striped">
					<thead>
						<tr>
							<th>{ __( 'Site', 'dbvc' ) }</th>
							<th>{ __( 'What happens', 'dbvc' ) }</th>
							{ staged && <th>{ __( 'Cohort', 'dbvc' ) }</th> }
						</tr>
					</thead>
					<tbody>
						{ targets.map( ( target ) => (
							<tr key={ target.environment_id }>
								<td>
									<b>
										{ target.label ||
											target.environment_id }
									</b>
									<div className="subtle">
										<code>{ target.environment_id }</code> ·{ ' ' }
										{ target.client_id }
									</div>
								</td>
								<td>
									<PublishTargetActions target={ target } />
								</td>
								{ staged && (
									<td>
										<input
											type="number"
											min="0"
											className="dbvc-ce-cohort-input"
											value={
												cohortOf[
													target.environment_id
												] || 0
											}
											onChange={ ( event ) =>
												setCohortOf( {
													...cohortOf,
													[ target.environment_id ]:
														event.target.value,
												} )
											}
										/>
									</td>
								) }
							</tr>
						) ) }
					</tbody>
				</table>
			</div>
			<div className="dbvc-ce-wizfoot">
				<button
					type="button"
					className="btn btn--ghost"
					onClick={ onBack }
				>
					← { __( 'Back', 'dbvc' ) }
				</button>
				<span className="spacer" />
				<button
					type="button"
					className="btn btn--primary"
					onClick={ onNext }
				>
					{ __( 'Review & push', 'dbvc' ) } →
				</button>
			</div>
		</div>
	);
}

function PublishTargetActions( { target } ) {
	const items = ( target.items || [] ).filter(
		( item ) => item.action !== 'up_to_date'
	);
	if ( items.length === 0 ) {
		return <Badge state="synchronized">{ __( 'In sync', 'dbvc' ) }</Badge>;
	}
	return (
		<span className="dbvc-ce-actionlist">
			{ items.map( ( item ) => (
				<Badge
					key={ item.definition_uid }
					state={ PLAN_ACTION_BADGE[ item.action ] || 'unknown' }
				>
					{ planActionLabel( item.action ) }
				</Badge>
			) ) }
		</span>
	);
}

function PublishStepReview( { summary, busy, onBack, onPush } ) {
	const sites = summary.targets || 0;
	return (
		<div className="dbvc-tools-panel">
			<h3>{ __( 'Review & push', 'dbvc' ) }</h3>
			<p className="sub">
				{ sprintf(
					/* translators: 1: updates, 2: new objects, 3: kept */
					__(
						'%1$d updates · %2$d new objects · %3$d kept (locked). Approved client work is not touched.',
						'dbvc'
					),
					summary.replace || 0,
					summary.create || 0,
					summary.skip_override || 0
				) }
			</p>
			<div className="dbvc-ce-wizfoot">
				<button
					type="button"
					className="btn btn--ghost"
					onClick={ onBack }
				>
					← { __( 'Back', 'dbvc' ) }
				</button>
				<span className="spacer" />
				<button
					type="button"
					className="btn btn--primary"
					disabled={ busy === 'push' || sites === 0 }
					onClick={ onPush }
				>
					{ busy === 'push'
						? __( 'Pushing…', 'dbvc' )
						: sprintf(
								/* translators: %d: number of sites */
								_n(
									'Push to %d site',
									'Push to %d sites',
									sites,
									'dbvc'
								),
								sites
						  ) }
				</button>
			</div>
		</div>
	);
}

function PublishProgress( {
	campaign,
	busy,
	onReload,
	onAdvance,
	onResume,
	onRetry,
	onWithdraw,
} ) {
	if ( ! campaign ) {
		return <p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>;
	}
	const targets = campaign.targets || [];
	const isRunning = campaign.state === 'running';
	const isPaused = campaign.state === 'paused';
	return (
		<div className="dbvc-tools-panel">
			<div className="dbvc-ce-panel__head">
				<h3>
					{ __( 'Campaign', 'dbvc' ) }{ ' ' }
					<Badge
						state={
							CAMPAIGN_STATE_BADGE[ campaign.state ] || 'unknown'
						}
					>
						{ campaignStateLabel( campaign.state ) }
					</Badge>
				</h3>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ onReload }
				>
					{ __( 'Refresh', 'dbvc' ) }
				</button>
			</div>
			<p className="subtle">
				<code>{ campaign.campaign_uid }</code> · v{ campaign.version }
			</p>
			<div className="dbvc-ce-btnrow">
				{ ( isRunning || isPaused ) && (
					<button
						type="button"
						className="btn btn--small"
						disabled={ busy === 'advance' }
						onClick={ onAdvance }
					>
						{ __( 'Advance', 'dbvc' ) }
					</button>
				) }
				{ isPaused && (
					<button
						type="button"
						className="btn btn--small btn--primary"
						disabled={ busy === 'resume' }
						onClick={ onResume }
					>
						{ __( 'Resume', 'dbvc' ) }
					</button>
				) }
				{ ( isRunning || isPaused ) && (
					<button
						type="button"
						className="btn btn--small btn--ghost"
						disabled={ busy === 'withdraw' }
						onClick={ onWithdraw }
					>
						{ __( 'Withdraw', 'dbvc' ) }
					</button>
				) }
			</div>
			<div className="tablewrap">
				<table className="widefat striped">
					<thead>
						<tr>
							<th>{ __( 'Site', 'dbvc' ) }</th>
							<th>{ __( 'Cohort', 'dbvc' ) }</th>
							<th>{ __( 'State', 'dbvc' ) }</th>
							<th>{ __( 'Detail', 'dbvc' ) }</th>
							<th></th>
						</tr>
					</thead>
					<tbody>
						{ targets.map( ( target ) => (
							<tr key={ target.target_environment_id }>
								<td>
									<code>
										{ target.target_environment_id }
									</code>
								</td>
								<td>{ target.cohort }</td>
								<td>
									<Badge
										state={
											CAMPAIGN_TARGET_BADGE[
												target.state
											] || 'unknown'
										}
									>
										{ campaignTargetLabel( target.state ) }
									</Badge>
								</td>
								<td className="subtle">{ target.detail }</td>
								<td>
									{ target.state === 'failed' && (
										<button
											type="button"
											className="btn btn--small btn--ghost"
											disabled={
												busy ===
												`retry:${ target.target_environment_id }`
											}
											onClick={ () =>
												onRetry(
													target.target_environment_id
												)
											}
										>
											{ __( 'Retry', 'dbvc' ) }
										</button>
									) }
								</td>
							</tr>
						) ) }
					</tbody>
				</table>
			</div>
		</div>
	);
}

function Sync( { notify, onChanges } ) {
	const [ environments, setEnvironments ] = useState( [] );
	const [ pair, setPair ] = useState( { source: '', target: '' } );
	const [ policy, setPolicy ] = useState( null );
	const [ counts, setCounts ] = useState( null );
	const [ proposal, setProposal ] = useState( null );
	const [ busy, setBusy ] = useState( '' );
	const [ form, setForm ] = useState( {
		mode: 'manual',
		conflict_policy: 'hold',
		cadence: 'manual',
		max_objects: 25,
		create_new: false,
		propagate_deletions: false,
		enabled: true,
		domains: {
			'bricks.global_class': false,
			'bricks.variable': false,
			'wp.service': false,
		},
		extra: '',
	} );

	const loadEnvironments = useCallback( async () => {
		try {
			const envs = await apiFetch( {
				path: 'agency/environments?limit=200',
			} );
			setEnvironments( envs.environments || [] );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ notify ] );

	useEffect( () => {
		loadEnvironments();
	}, [ loadEnvironments ] );

	const enabledEnvironments = useMemo(
		() => environments.filter( ( e ) => e.status !== 'revoked' ),
		[ environments ]
	);

	const sourceEnv = useMemo(
		() =>
			environments.find( ( e ) => e.environment_id === pair.source ) ||
			null,
		[ environments, pair.source ]
	);

	const targetEnvironments = useMemo( () => {
		if ( ! sourceEnv ) {
			return enabledEnvironments;
		}
		return enabledEnvironments.filter(
			( e ) =>
				e.environment_id !== sourceEnv.environment_id &&
				e.agency_id === sourceEnv.agency_id &&
				e.client_id === sourceEnv.client_id
		);
	}, [ enabledEnvironments, sourceEnv ] );

	// Populate the editor form from a loaded policy (or reset to defaults).
	const applyPolicyToForm = useCallback( ( loaded ) => {
		const base = {
			'bricks.global_class': false,
			'bricks.variable': false,
			'wp.service': false,
		};
		if ( ! loaded ) {
			setForm( ( f ) => ( {
				...f,
				mode: 'manual',
				conflict_policy: 'hold',
				cadence: 'manual',
				max_objects: 25,
				create_new: false,
				propagate_deletions: false,
				enabled: true,
				domains: base,
				extra: '',
			} ) );
			return;
		}
		const extra = [];
		( loaded.scope_domains || [] ).forEach( ( d ) => {
			if ( d in base ) {
				base[ d ] = true;
			} else {
				extra.push( d );
			}
		} );
		setForm( {
			mode: loaded.mode,
			conflict_policy: loaded.conflict_policy,
			cadence: loaded.cadence || 'manual',
			max_objects: loaded.max_objects,
			create_new: !! loaded.create_new,
			propagate_deletions: !! loaded.propagate_deletions,
			enabled: !! loaded.enabled,
			domains: base,
			extra: extra.join( ', ' ),
		} );
	}, [] );

	const loadPair = useCallback(
		async ( source, target ) => {
			if ( ! source || ! target ) {
				return;
			}
			setBusy( 'load' );
			setProposal( null );
			try {
				const [ pol, cmp ] = await Promise.all( [
					apiFetch( {
						path: `agency/sync-policies?source=${ encodeURIComponent(
							source
						) }&target=${ encodeURIComponent( target ) }`,
					} ).catch( () => null ),
					apiFetch( {
						path: `agency/compare?source=${ encodeURIComponent(
							source
						) }&target=${ encodeURIComponent( target ) }`,
					} ),
				] );
				const loaded = pol && pol.policy ? pol.policy : null;
				setPolicy( loaded );
				applyPolicyToForm( loaded );
				setCounts( cmp && ! cmp.code ? cmp.counts : null );
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
			setBusy( '' );
		},
		[ notify, applyPolicyToForm ]
	);

	const choosePair = ( source, target ) => {
		setPair( { source, target } );
		setPolicy( null );
		setCounts( null );
		setProposal( null );
		if ( source && target ) {
			loadPair( source, target );
		}
	};

	const scopeDomains = useMemo( () => {
		const base = Object.keys( form.domains ).filter(
			( d ) => form.domains[ d ]
		);
		const extra = form.extra
			.split( /[\s,]+/ )
			.map( toDomainToken )
			.filter( Boolean );
		return Array.from( new Set( [ ...base, ...extra ] ) );
	}, [ form ] );

	const savePolicy = async ( event ) => {
		event.preventDefault();
		if ( ! pair.source || ! pair.target ) {
			notify( 'error', __( 'Choose a source and a target.', 'dbvc' ) );
			return;
		}
		setBusy( 'save' );
		try {
			await apiFetch( {
				path: 'agency/sync-policy-set',
				method: 'POST',
				data: {
					source: pair.source,
					target: pair.target,
					mode: form.mode,
					conflict_policy: form.conflict_policy,
					cadence: form.cadence,
					max_objects: Number( form.max_objects ) || 25,
					create_new: form.create_new,
					propagate_deletions: form.propagate_deletions,
					enabled: form.enabled,
					scope: scopeDomains.join( ',' ),
				},
			} );
			notify( 'success', __( 'Sync policy saved.', 'dbvc' ) );
			await loadPair( pair.source, pair.target );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const deletePolicy = async () => {
		setBusy( 'delete' );
		try {
			await apiFetch( {
				path: 'agency/sync-policy-delete',
				method: 'POST',
				data: { source: pair.source, target: pair.target },
			} );
			notify( 'success', __( 'Sync policy deleted.', 'dbvc' ) );
			await loadPair( pair.source, pair.target );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const runSync = async ( dryRun ) => {
		setBusy( dryRun ? 'preview' : 'sync' );
		setProposal( null );
		try {
			const result = await apiFetch( {
				path: 'agency/sync-now',
				method: 'POST',
				data: {
					source: pair.source,
					target: pair.target,
					dry_run: dryRun,
				},
			} );
			setProposal( result );
			if ( ! dryRun ) {
				if ( result.release ) {
					notify(
						'success',
						sprintf(
							/* translators: 1: release uid, 2: item count */
							__(
								'Release %1$s proposed with %2$d object(s); it seals once the source delivers payloads, then approve it.',
								'dbvc'
							),
							result.release.release_uid,
							result.proposed_count
						)
					);
				} else {
					notify(
						'success',
						__(
							'Nothing to propose — the pair is in sync.',
							'dbvc'
						)
					);
				}
				await loadPair( pair.source, pair.target );
			}
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	// Auto mode: drive one reconcile step (propose → seal → rollout → apply → clear).
	const runAdvance = async () => {
		setBusy( 'advance' );
		setProposal( null );
		try {
			const result = await apiFetch( {
				path: 'agency/sync-advance',
				method: 'POST',
				data: { source: pair.source, target: pair.target },
			} );
			setProposal( result );
			notify(
				'success',
				sprintf(
					/* translators: %s: reconcile phase */
					__( 'Auto step: %s.', 'dbvc' ),
					result.note
				)
			);
			await loadPair( pair.source, pair.target );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const hasPair = !! ( pair.source && pair.target );
	const canPropose = policy && policy.enabled && policy.mode !== 'manual';
	// auto and report are the hub-driven (tracked) modes: both expose Advance.
	const isTracked =
		policy &&
		policy.enabled &&
		( policy.mode === 'auto' || policy.mode === 'report' );
	const inFlight =
		policy && ( policy.active_release_uid || policy.active_rollout_uid );

	return (
		<div className="dbvc-ce-grid">
			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Parity', 'dbvc' ) }</h2>
						<span className="dbvc-ce-asof">
							{ __( 'source → target', 'dbvc' ) }
						</span>
					</div>
					<div className="dbvc-ce-field">
						<label htmlFor="dbvc-ce-sync-source">
							{ __( 'Source', 'dbvc' ) }
						</label>
						<select
							id="dbvc-ce-sync-source"
							value={ pair.source }
							onChange={ ( e ) =>
								choosePair( e.target.value, '' )
							}
						>
							<option value="">
								{ __( '— choose —', 'dbvc' ) }
							</option>
							{ enabledEnvironments.map( ( e ) => (
								<option
									key={ e.environment_id }
									value={ e.environment_id }
								>
									{ e.environment_id }
								</option>
							) ) }
						</select>
					</div>
					<div className="dbvc-ce-field">
						<label htmlFor="dbvc-ce-sync-target">
							{ __( 'Target', 'dbvc' ) }
						</label>
						<select
							id="dbvc-ce-sync-target"
							value={ pair.target }
							disabled={ ! pair.source }
							onChange={ ( e ) =>
								choosePair( pair.source, e.target.value )
							}
						>
							<option value="">
								{ __( '— choose —', 'dbvc' ) }
							</option>
							{ targetEnvironments.map( ( e ) => (
								<option
									key={ e.environment_id }
									value={ e.environment_id }
								>
									{ e.environment_id }
								</option>
							) ) }
						</select>
					</div>

					{ hasPair && counts && (
						<div style={ { marginTop: 12 } }>
							<h3 style={ { margin: '0 0 8px' } }>
								{ __( 'Comparison', 'dbvc' ) }
							</h3>
							<div className="dbvc-ce-parity-counts">
								{ COMPARE_STATES.map( ( state ) => (
									<span
										key={ state }
										style={ {
											display: 'inline-block',
											marginRight: 12,
											marginBottom: 6,
										} }
									>
										<Badge state={ state }>{ state }</Badge>{ ' ' }
										<strong>
											{ counts[ state ] || 0 }
										</strong>
									</span>
								) ) }
							</div>
						</div>
					) }

					{ hasPair && (
						<div style={ { marginTop: 12 } }>
							<button
								type="button"
								className="btn"
								disabled={ ! canPropose }
								aria-busy={ busy === 'preview' }
								onClick={ () => runSync( true ) }
							>
								{ __( 'Preview proposal', 'dbvc' ) }
							</button>{ ' ' }
							<button
								type="button"
								className="btn btn--primary"
								disabled={ ! canPropose }
								aria-busy={ busy === 'sync' }
								onClick={ () => runSync( false ) }
							>
								{ __( 'Sync now', 'dbvc' ) }
							</button>
							{ isTracked && (
								<>
									{ ' ' }
									<button
										type="button"
										className="btn"
										aria-busy={ busy === 'advance' }
										onClick={ runAdvance }
									>
										{ __( 'Advance', 'dbvc' ) }
									</button>
									{ policy.mode === 'report' && onChanges && (
										<>
											{ ' ' }
											<button
												type="button"
												className="btn btn--ghost"
												onClick={ onChanges }
											>
												{ __(
													'Open Site Changes',
													'dbvc'
												) }
											</button>
										</>
									) }
								</>
							) }
							{ ! canPropose && (
								<p className="description">
									{ __(
										'Set an enabled assisted or auto policy to propose a sync.',
										'dbvc'
									) }
								</p>
							) }
							{ inFlight && (
								<p className="description">
									{ __( 'Auto cycle in flight —', 'dbvc' ) }{ ' ' }
									{ policy.last_run_note ||
										( policy.active_rollout_uid
											? 'rollout'
											: 'release' ) }
								</p>
							) }
						</div>
					) }

					{ proposal && (
						<div style={ { marginTop: 12 } }>
							<h3 style={ { margin: '0 0 8px' } }>
								{ proposal.dry_run
									? __( 'Would propose', 'dbvc' )
									: __( 'Proposed', 'dbvc' ) }
							</h3>
							{ proposal.proposed_count === 0 ? (
								<p className="dbvc-ce-empty">
									{ __(
										'Nothing to propose — no outgoing objects the policy covers.',
										'dbvc'
									) }
								</p>
							) : (
								<>
									{ proposal.release && (
										<p className="description">
											{ sprintf(
												/* translators: %s: release uid */
												__(
													'Open release %s — seals when the source delivers payloads, then approve on the Releases tab.',
													'dbvc'
												),
												proposal.release.release_uid
											) }
										</p>
									) }
									<table className="widefat striped">
										<thead>
											<tr>
												<th>
													{ __( 'Domain', 'dbvc' ) }
												</th>
												<th>
													{ __( 'Instance', 'dbvc' ) }
												</th>
											</tr>
										</thead>
										<tbody>
											{ proposal.proposed.map(
												( row ) => (
													<tr
														key={ `${ row.domain }|${ row.instance_uid }` }
													>
														<td>
															<code>
																{ row.domain }
															</code>
														</td>
														<td>
															<code>
																{
																	row.instance_uid
																}
															</code>
														</td>
													</tr>
												)
											) }
										</tbody>
									</table>
								</>
							) }
							{ proposal.skipped && (
								<p className="description">
									{ __( 'Skipped', 'dbvc' ) }:{ ' ' }
									{ Object.entries( proposal.skipped )
										.filter( ( [ , n ] ) => n > 0 )
										.map(
											( [ key, n ] ) => `${ key } ${ n }`
										)
										.join( ' · ' ) || __( 'none', 'dbvc' ) }
								</p>
							) }
						</div>
					) }
				</div>
			</div>

			<div>
				<div className="dbvc-tools-panel">
					<div className="dbvc-ce-panel__head">
						<h2>{ __( 'Sync policy', 'dbvc' ) }</h2>
						{ policy && (
							<span className="dbvc-ce-asof">
								{ __( 'saved', 'dbvc' ) }
							</span>
						) }
					</div>
					{ ! hasPair ? (
						<p className="dbvc-ce-empty">
							{ __(
								'Choose a source and target to view or edit its sync policy.',
								'dbvc'
							) }
						</p>
					) : (
						<form
							className="dbvc-ce-inv-form"
							onSubmit={ savePolicy }
						>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-sync-mode">
									{ __( 'Mode', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-sync-mode"
									value={ form.mode }
									onChange={ ( e ) =>
										setForm( {
											...form,
											mode: e.target.value,
										} )
									}
								>
									<option value="manual">
										{ __(
											'manual (operator builds releases)',
											'dbvc'
										) }
									</option>
									<option value="assisted">
										{ __(
											'assisted (auto-propose, you approve)',
											'dbvc'
										) }
									</option>
									<option value="auto">
										{ __(
											'auto (propose + apply within caps)',
											'dbvc'
										) }
									</option>
									<option value="report">
										{ __(
											'report only (tell me what changed, never apply)',
											'dbvc'
										) }
									</option>
								</select>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-sync-conflict">
									{ __( 'On conflict', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-sync-conflict"
									value={ form.conflict_policy }
									onChange={ ( e ) =>
										setForm( {
											...form,
											conflict_policy: e.target.value,
										} )
									}
								>
									<option value="hold">
										{ __(
											'hold (never auto-resolve)',
											'dbvc'
										) }
									</option>
									<option value="source_wins">
										{ __(
											'source_wins (propose overwrite)',
											'dbvc'
										) }
									</option>
									<option value="skip">
										{ __( 'skip', 'dbvc' ) }
									</option>
								</select>
							</div>
							<fieldset
								className="dbvc-ce-field"
								style={ { border: 0, margin: 0, padding: 0 } }
							>
								<legend style={ { padding: 0 } }>
									{ __( 'Scope (blank = all)', 'dbvc' ) }
								</legend>
								{ Object.keys( form.domains ).map( ( d ) => {
									const cid = `dbvc-ce-sync-dom-${ d.replace(
										/[^a-z0-9]+/gi,
										'-'
									) }`;
									return (
										<label
											key={ d }
											htmlFor={ cid }
											style={ {
												display: 'block',
												fontWeight: 'normal',
											} }
										>
											<input
												id={ cid }
												type="checkbox"
												checked={ form.domains[ d ] }
												onChange={ ( e ) =>
													setForm( {
														...form,
														domains: {
															...form.domains,
															[ d ]: e.target
																.checked,
														},
													} )
												}
											/>{ ' ' }
											<code>{ d }</code>
										</label>
									);
								} ) }
							</fieldset>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-sync-extra">
									{ __( 'Custom post types', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-sync-extra"
									type="text"
									placeholder={ __(
										'portfolio, wp.post:case_study',
										'dbvc'
									) }
									value={ form.extra }
									onChange={ ( e ) =>
										setForm( {
											...form,
											extra: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-sync-max">
									{ __( 'Max objects per run', 'dbvc' ) }
								</label>
								<input
									id="dbvc-ce-sync-max"
									type="number"
									min={ 1 }
									max={ 500 }
									value={ form.max_objects }
									onChange={ ( e ) =>
										setForm( {
											...form,
											max_objects: e.target.value,
										} )
									}
								/>
							</div>
							<div className="dbvc-ce-field">
								<label htmlFor="dbvc-ce-sync-cadence">
									{ __( 'Auto cadence', 'dbvc' ) }
								</label>
								<select
									id="dbvc-ce-sync-cadence"
									value={ form.cadence }
									onChange={ ( e ) =>
										setForm( {
											...form,
											cadence: e.target.value,
										} )
									}
								>
									<option value="manual">
										{ __(
											'manual (Sync now / Advance only)',
											'dbvc'
										) }
									</option>
									<option value="every15">
										{ __( 'every 15 minutes', 'dbvc' ) }
									</option>
									<option value="hourly">
										{ __( 'hourly', 'dbvc' ) }
									</option>
									<option value="daily">
										{ __( 'daily', 'dbvc' ) }
									</option>
								</select>
								<p className="description">
									{ __(
										'How often the hub cron starts a new cycle (auto and report modes); an in-flight cycle advances every tick.',
										'dbvc'
									) }
								</p>
							</div>
							<label
								htmlFor="dbvc-ce-sync-createnew"
								style={ {
									display: 'block',
									fontWeight: 'normal',
								} }
							>
								<input
									id="dbvc-ce-sync-createnew"
									type="checkbox"
									checked={ form.create_new }
									onChange={ ( e ) =>
										setForm( {
											...form,
											create_new: e.target.checked,
										} )
									}
								/>{ ' ' }
								{ __(
									'Propose creating new objects on the target',
									'dbvc'
								) }
							</label>
							<label
								htmlFor="dbvc-ce-sync-deletions"
								style={ {
									display: 'block',
									fontWeight: 'normal',
								} }
							>
								<input
									id="dbvc-ce-sync-deletions"
									type="checkbox"
									checked={ form.propagate_deletions }
									onChange={ ( e ) =>
										setForm( {
											...form,
											propagate_deletions:
												e.target.checked,
										} )
									}
								/>{ ' ' }
								{ __(
									'Propose propagating deletions (trash)',
									'dbvc'
								) }
							</label>
							<label
								htmlFor="dbvc-ce-sync-enabled"
								style={ {
									display: 'block',
									fontWeight: 'normal',
								} }
							>
								<input
									id="dbvc-ce-sync-enabled"
									type="checkbox"
									checked={ form.enabled }
									onChange={ ( e ) =>
										setForm( {
											...form,
											enabled: e.target.checked,
										} )
									}
								/>{ ' ' }
								{ __( 'Policy enabled', 'dbvc' ) }
							</label>
							<div style={ { marginTop: 8 } }>
								<button
									type="submit"
									className="btn btn--primary"
									aria-busy={ busy === 'save' }
								>
									{ policy
										? __( 'Update policy', 'dbvc' )
										: __( 'Create policy', 'dbvc' ) }
								</button>{ ' ' }
								{ policy && (
									<button
										type="button"
										className="btn btn--small"
										aria-busy={ busy === 'delete' }
										onClick={ deletePolicy }
									>
										{ __( 'Delete', 'dbvc' ) }
									</button>
								) }
							</div>
						</form>
					) }
				</div>
			</div>
		</div>
	);
}

/* ------------------------------------------------------------------------- */
/* Site Changes — the change report (CR-3b).                                 */
/*                                                                            */
/* The simple page is the default surface (approved mockup                    */
/* docs/implementation/active/mockups/change-report-mockup.html): one calm    */
/* column of objects that appear as each report-mode pass records them, one   */
/* decision per item in plain words (Done / Leave it / Remind me tomorrow /   */
/* Sorted), drill-down one click away ("Show technical names"), and a "Full   */
/* console" toggle for runs, bulk decisions, promote and purge. Nothing here  */
/* applies anything: the operator edits LocalWP by hand, then says Done.      */
/* ------------------------------------------------------------------------- */

const CHANGE_LABEL_TONE = {
	created: 'positive',
	updated: 'directional',
	removed: 'negative',
	conflict: 'caution',
	local_only: 'neutral',
	converged: 'positive',
	locked: 'caution',
	unknown: 'uncertain',
	baseline_required: 'uncertain',
};

const CHANGE_LABEL_GLYPH = {
	created: '▣',
	updated: '▤',
	removed: '▤',
	conflict: '◈',
	local_only: '▤',
	converged: '✓',
	locked: '🔒',
	unknown: '?',
	baseline_required: '?',
};

function changeOpState( operation ) {
	if ( operation === 'add' ) {
		return 'created';
	}
	return operation === 'remove' ? 'removed' : 'changed';
}

function changeOpLabel( operation ) {
	if ( operation === 'add' ) {
		return __( 'New', 'dbvc' );
	}
	return operation === 'remove'
		? __( 'Removed', 'dbvc' )
		: __( 'Changed', 'dbvc' );
}

function changeDoneLabel( label ) {
	if ( label === 'removed' ) {
		return __( 'Done — removed on the target', 'dbvc' );
	}
	return label === 'created'
		? __( 'Done — created on the target', 'dbvc' )
		: __( 'Done — I updated the target', 'dbvc' );
}

function changeLeaveLabel( label ) {
	if ( label === 'removed' ) {
		return __( 'Keep it on the target', 'dbvc' );
	}
	return label === 'created'
		? __( "Don't need it on the target", 'dbvc' )
		: __( 'Leave the target as it is', 'dbvc' );
}

function changeDecisionCell( item ) {
	if ( item.decision ) {
		return (
			<span className="subtle">
				{ item.decision.decision } · { item.decision.verify_state }
			</span>
		);
	}
	return (
		<span className="subtle">
			{ item.resolved ? __( 'settled', 'dbvc' ) : __( 'open', 'dbvc' ) }
		</span>
	);
}

function changeDecisionToast( decision ) {
	const map = {
		reconciled: __(
			'Done — the next pass checks that the two sites match.',
			'dbvc'
		),
		ignored: __(
			'Left as is. It comes back if staging changes it again.',
			'dbvc'
		),
		snoozed: __( 'Snoozed until tomorrow.', 'dbvc' ),
	};
	return map[ decision ] || __( 'Reopened.', 'dbvc' );
}

function changeItemRef( item ) {
	return `${ item.domain }:${ item.instance_uid }`;
}

function changeDomainLabel( domain ) {
	const map = {
		'bricks.global_class': __( 'Global class', 'dbvc' ),
		'bricks.variable': __( 'Variable', 'dbvc' ),
		'wp.service': __( 'Service', 'dbvc' ),
		'wp.bricks:components': __( 'Component', 'dbvc' ),
		'wp.bricks:color_palette': __( 'Color palette', 'dbvc' ),
		'wp.bricks:theme_styles': __( 'Theme styles', 'dbvc' ),
		'wp.bricks:breakpoints': __( 'Breakpoints', 'dbvc' ),
	};
	if ( map[ domain ] ) {
		return map[ domain ];
	}
	if ( domain.startsWith( 'wp.post:' ) ) {
		const type = domain.slice( 'wp.post:'.length );
		return type === 'bricks_template'
			? __( 'Template', 'dbvc' )
			: type.charAt( 0 ).toUpperCase() + type.slice( 1 );
	}
	if ( domain.startsWith( 'wp.' ) ) {
		return domain.slice( 3 ).replace( /_/g, ' ' );
	}
	return domain;
}

/**
 * Plain-language "what changed" line for a card head.
 *
 * @param {Object} item
 * @return {string} One plain-language line for the card head.
 */
function changeWhatText( item ) {
	const n = item.path_count || 0;
	switch ( item.label ) {
		case 'created':
			return __(
				"A new object that doesn't exist on the target yet.",
				'dbvc'
			);
		case 'removed':
			return __(
				'Removed on staging. It still exists on the target.',
				'dbvc'
			);
		case 'conflict':
			return __(
				'Changed on staging and on the target since the snapshot.',
				'dbvc'
			);
		case 'local_only':
			return __(
				'Changed on the target only; staging has not. Nothing to do.',
				'dbvc'
			);
		case 'converged':
			return __( 'Both sites match now.', 'dbvc' );
		case 'locked':
			return __(
				'Protected on the target (approved client work); not transported.',
				'dbvc'
			);
		case 'unknown':
			return __(
				'One side is not reporting, so this cannot be compared yet.',
				'dbvc'
			);
		case 'baseline_required':
			return __(
				'No agreed starting point for this object yet.',
				'dbvc'
			);
		default:
			if ( item.receipt_outcome === 'blocked' ) {
				return __(
					'Changed on staging; the target could not read it (see details).',
					'dbvc'
				);
			}
			return n
				? sprintf(
						/* translators: %d: number of changed fields */
						_n(
							'%d field changed on staging.',
							'%d fields changed on staging.',
							n,
							'dbvc'
						),
						n
				  )
				: __( 'Changed on staging.', 'dbvc' );
	}
}

/**
 * A human name for a dot-path: the last meaningful segment, Bricks element
 * trees read as "Section › element › setting".
 *
 * @param {string} path
 * @return {string} A human name for the path.
 */
function changePathLabel( path ) {
	const parts = String( path || '' ).split( '.' );
	const friendly = {
		post_title: __( 'Title', 'dbvc' ),
		post_content: __( 'Content', 'dbvc' ),
		post_excerpt: __( 'Excerpt', 'dbvc' ),
		post_name: __( 'Slug', 'dbvc' ),
		post_status: __( 'Status', 'dbvc' ),
		menu_order: __( 'Menu order', 'dbvc' ),
		name: __( 'Name', 'dbvc' ),
		label: __( 'Label', 'dbvc' ),
		settings: __( 'Settings', 'dbvc' ),
		text: __( 'Text', 'dbvc' ),
		image: __( 'Image', 'dbvc' ),
		id: __( 'Id', 'dbvc' ),
	};
	if ( parts.length === 1 ) {
		return friendly[ parts[ 0 ] ] || parts[ 0 ];
	}
	const last = parts[ parts.length - 1 ];
	const where = parts
		.filter(
			( p ) =>
				! /^\d+$/.test( p ) &&
				! [
					'meta',
					'settings',
					'_bricks_page_content_2',
					'content',
				].includes( p )
		)
		.slice( 0, -1 )
		.map( ( p ) => p.replace( /^_/, '' ).replace( /_/g, ' ' ) );
	const leaf =
		friendly[ last ] || last.replace( /^_/, '' ).replace( /[_-]/g, ' ' );
	return where.length ? `${ leaf } · ${ where.join( ' › ' ) }` : leaf;
}

function changeStatusText( status ) {
	if ( ! status?.enabled ) {
		return { tone: 'neutral', text: __( 'Paused', 'dbvc' ) };
	}
	if ( status.mode !== 'report' ) {
		return {
			tone: 'neutral',
			text: sprintf(
				/* translators: %s: sync policy mode */
				__( 'Mode %s — not a report pair', 'dbvc' ),
				status.mode
			),
		};
	}
	const note = String( status.last_run_note || '' );
	if ( note.startsWith( 'stale_target' ) ) {
		return {
			tone: 'uncertain',
			text: sprintf(
				/* translators: %s: relative time */
				__(
					"The target hasn't checked in since %s. Usually it is just closed.",
					'dbvc'
				),
				relative(
					status.target_last_seen_at || status.target_last_contact_at
				)
			),
		};
	}
	if ( note.startsWith( 'stale_source' ) ) {
		return {
			tone: 'uncertain',
			text: sprintf(
				/* translators: %s: relative time */
				__( "Staging hasn't checked in since %s.", 'dbvc' ),
				relative(
					status.source_last_seen_at || status.source_last_contact_at
				)
			),
		};
	}
	if ( note.startsWith( 'unstable_source' ) ) {
		return {
			tone: 'caution',
			text: __(
				'Staging kept changing while we were reading it. Retrying next hour.',
				'dbvc'
			),
		};
	}
	if ( note.startsWith( 'frozen_target' ) ) {
		return {
			tone: 'caution',
			text: __(
				'The target is in a maintenance freeze; checking resumes after it.',
				'dbvc'
			),
		};
	}
	if ( status.in_flight ) {
		return { tone: 'directional', text: __( 'Checking…', 'dbvc' ) };
	}
	return {
		tone: 'positive',
		text: sprintf(
			/* translators: %s: relative time */
			__( 'Watching · checked %s', 'dbvc' ),
			relative( status.last_run_at )
		),
	};
}

function ChangeValues( { path, tech } ) {
	const hasValues =
		path.before_value !== undefined || path.after_value !== undefined;
	if ( ! hasValues ) {
		return (
			<p className="dbvc-ce-muted dbvc-ce-vals__none">
				{ __(
					'Values are not included (the target keeps them off).',
					'dbvc'
				) }
			</p>
		);
	}
	const cell = ( value, side ) => (
		<div className={ `dbvc-ce-vals__cell dbvc-ce-vals__cell--${ side }` }>
			<span className="dbvc-ce-vals__lab">
				{ side === 'before'
					? __( 'Target', 'dbvc' )
					: __( 'Staging', 'dbvc' ) }
			</span>
			<span className={ tech ? 'dbvc-ce-hash' : undefined }>
				{ value === undefined || value === null
					? __( '(absent)', 'dbvc' )
					: String( value ) }
			</span>
		</div>
	);
	return (
		<div className="dbvc-ce-vals">
			{ cell( path.before_value, 'before' ) }
			{ cell( path.after_value, 'after' ) }
		</div>
	);
}

function ChangeCard( { item, busy, onDecide, onOpen } ) {
	const [ open, setOpen ] = useState( false );
	const [ tech, setTech ] = useState( false );
	const needsLook = item.needs_look;
	const isConflict = item.label === 'conflict';
	const decision = item.decision;
	const decisionLabel = decision
		? {
				reconciled: __( 'Done', 'dbvc' ),
				ignored: __( 'Left as is', 'dbvc' ),
				snoozed: __( 'Snoozed', 'dbvc' ),
				promoted: __( 'Release created', 'dbvc' ),
		  }[ decision.decision ] || decision.decision
		: '';
	const verifyLabel = decision
		? {
				pending: __( 'checking next pass', 'dbvc' ),
				verified: __( 'verified', 'dbvc' ),
				still_differs: __( 'still differs', 'dbvc' ),
				muted: '',
				changed_again: __( 'changed again', 'dbvc' ),
				snoozed: __( 'until tomorrow', 'dbvc' ),
				due: __( 'due', 'dbvc' ),
		  }[ decision.verify_state ] || decision.verify_state
		: '';
	const isBusy = busy === changeItemRef( item );
	return (
		<article
			className={ `dbvc-ce-change dbvc-ce-change--${ item.label }${
				item.resolved ? ' is-resolved' : ''
			}` }
		>
			<div className="dbvc-ce-change__head">
				<span className="dbvc-ce-change__glyph" aria-hidden="true">
					{ CHANGE_LABEL_GLYPH[ item.label ] || '▤' }
				</span>
				<div className="dbvc-ce-change__main">
					<div className="dbvc-ce-change__title">
						<button
							type="button"
							className="dbvc-ce-linkbtn"
							aria-expanded={ open }
							onClick={ () => setOpen( ! open ) }
						>
							{ item.display_name || item.instance_uid }
						</button>
						<span className="dbvc-ce-tag">
							{ changeDomainLabel( item.domain ) }
						</span>
						<span
							className={ `dbvc-badge dbvc-badge--${
								CHANGE_LABEL_TONE[ item.label ] || 'neutral'
							}` }
						>
							{ item.label_text || item.label }
						</span>
						{ decision && (
							<span className="dbvc-badge dbvc-badge--neutral">
								{ decisionLabel }
								{ verifyLabel ? ` · ${ verifyLabel }` : '' }
							</span>
						) }
					</div>
					<p className="dbvc-ce-change__what">
						{ changeWhatText( item ) }
					</p>
					<p className="dbvc-ce-change__meta">
						{ relative( item.changed_at ) }
						{ item.receipt_outcome &&
						item.receipt_outcome !== 'ready' &&
						item.receipt_outcome !== ''
							? ` · ${ item.receipt_outcome }`
							: '' }
						{ item.truncated
							? ` · ${ __( 'list of fields cut short', 'dbvc' ) }`
							: '' }
					</p>
				</div>
				<div className="dbvc-ce-change__acts">
					{ needsLook && ! isConflict && (
						<button
							type="button"
							className="btn btn--small"
							disabled={ isBusy }
							onClick={ () => onDecide( item, 'reconciled' ) }
						>
							{ __( 'Done', 'dbvc' ) }
						</button>
					) }
					{ needsLook && isConflict && (
						<span className="dbvc-ce-muted">
							{ __( 'Open to compare', 'dbvc' ) }
						</span>
					) }
					{ ! needsLook && ! decision && (
						<span className="dbvc-ce-muted">
							{ __( 'No action needed', 'dbvc' ) }
						</span>
					) }
				</div>
			</div>
			{ open && (
				<div className="dbvc-ce-change__body">
					{ isConflict && (
						<div className="dbvc-inline-notice dbvc-inline-notice--warning">
							<p>
								<strong>
									{ __(
										'Both copies differ from the snapshot.',
										'dbvc'
									) }
								</strong>{ ' ' }
								{ __(
									'Pick the one you want by hand on the target, then press "Sorted". The next pass checks that the two match.',
									'dbvc'
								) }
							</p>
						</div>
					) }
					{ item.blockers && item.blockers.length > 0 && (
						<p className="dbvc-ce-hint">
							{ __( 'The target reported:', 'dbvc' ) }{ ' ' }
							<code>{ item.blockers.join( ', ' ) }</code>
						</p>
					) }
					{ item.paths.length > 0 && (
						<>
							<div className="dbvc-ce-change__h">
								<span>{ __( 'What changed', 'dbvc' ) }</span>
								<button
									type="button"
									className="dbvc-ce-linkbtn"
									onClick={ () => setTech( ! tech ) }
								>
									{ tech
										? __( 'Hide technical names', 'dbvc' )
										: __( 'Show technical names', 'dbvc' ) }
								</button>
							</div>
							<div className="dbvc-ce-flds">
								{ item.paths.map( ( path ) => (
									<div
										className="dbvc-ce-fld"
										key={ path.path }
									>
										<div className="dbvc-ce-fld__h">
											<span>
												{ changePathLabel( path.path ) }
											</span>
											{ tech && (
												<code className="dbvc-ce-fld__path">
													{ path.path }
												</code>
											) }
											<Badge
												state={ changeOpState(
													path.operation
												) }
											>
												{ changeOpLabel(
													path.operation
												) }
											</Badge>
										</div>
										<ChangeValues
											path={ path }
											tech={ tech }
										/>
									</div>
								) ) }
							</div>
						</>
					) }
					{ item.paths.length === 0 && item.label === 'removed' && (
						<p className="dbvc-ce-muted">
							{ __(
								'Nothing to compare — the whole object went. If you remove it on the target too, press Done. To keep it there, press "Keep it".',
								'dbvc'
							) }
						</p>
					) }
					{ isConflict && item.baseline_hash && (
						<p className="dbvc-ce-hint">
							{ __( 'Snapshot', 'dbvc' ) }:{ ' ' }
							<code className="dbvc-ce-hash">
								{ String( item.baseline_hash ).slice( 0, 12 ) }
							</code>
							{ ' · ' }
							{ __( 'Target', 'dbvc' ) }:{ ' ' }
							<code className="dbvc-ce-hash">
								{ String( item.target_hash || '' ).slice(
									0,
									12
								) }
							</code>
							{ ' · ' }
							{ __( 'Staging', 'dbvc' ) }:{ ' ' }
							<code className="dbvc-ce-hash">
								{ String( item.source_hash || '' ).slice(
									0,
									12
								) }
							</code>
						</p>
					) }
					<div className="dbvc-ce-change__foot">
						<button
							type="button"
							className="btn btn--small btn--ghost"
							onClick={ () => onOpen( item ) }
						>
							{ __( 'Copy details', 'dbvc' ) }
						</button>
						<span className="spacer" />
						{ needsLook && isConflict && (
							<>
								<button
									type="button"
									className="btn btn--small btn--primary"
									disabled={ isBusy }
									onClick={ () =>
										onDecide( item, 'reconciled', {
											rebaseline: true,
										} )
									}
								>
									{ __( 'Sorted — they match now', 'dbvc' ) }
								</button>
								<button
									type="button"
									className="btn btn--small btn--ghost"
									disabled={ isBusy }
									onClick={ () =>
										onDecide( item, 'snoozed' )
									}
								>
									{ __( 'Remind me tomorrow', 'dbvc' ) }
								</button>
							</>
						) }
						{ needsLook && ! isConflict && (
							<>
								<button
									type="button"
									className="btn btn--small btn--primary"
									disabled={ isBusy }
									onClick={ () =>
										onDecide( item, 'reconciled' )
									}
								>
									{ changeDoneLabel( item.label ) }
								</button>
								<button
									type="button"
									className="btn btn--small btn--ghost"
									disabled={ isBusy }
									onClick={ () =>
										onDecide( item, 'ignored' )
									}
								>
									{ changeLeaveLabel( item.label ) }
								</button>
							</>
						) }
						{ decision && (
							<button
								type="button"
								className="btn btn--small btn--ghost"
								disabled={ isBusy }
								onClick={ () => onDecide( item, 'clear' ) }
							>
								{ __( 'Reopen', 'dbvc' ) }
							</button>
						) }
					</div>
				</div>
			) }
		</article>
	);
}

// Full console: runs, per-run items with bulk decisions, promote and purge.
function ChangesConsole( { pair, notify, onChanged } ) {
	const [ runs, setRuns ] = useState( [] );
	const [ run, setRun ] = useState( '' );
	const [ items, setItems ] = useState( [] );
	const [ runInfo, setRunInfo ] = useState( null );
	const [ selected, setSelected ] = useState( {} );
	const [ busy, setBusy ] = useState( '' );
	const [ purgePreview, setPurgePreview ] = useState( null );

	const loadRuns = useCallback( async () => {
		try {
			const res = await apiFetch( {
				path: `agency/change-reports?source=${ encodeURIComponent(
					pair.source
				) }&target=${ encodeURIComponent( pair.target ) }&limit=50`,
			} );
			setRuns( res.reports || [] );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	}, [ pair, notify ] );

	const loadRun = useCallback(
		async ( uid ) => {
			setRun( uid );
			setSelected( {} );
			setRunInfo( null );
			if ( ! uid ) {
				setItems( [] );
				return;
			}
			try {
				const res = await apiFetch( {
					path: `agency/change-report?source=${ encodeURIComponent(
						pair.source
					) }&target=${ encodeURIComponent(
						pair.target
					) }&report=${ encodeURIComponent(
						uid
					) }&handled_limit=500`,
				} );
				setItems( [
					...( res.items || [] ),
					...( res.handled || [] ),
				] );
				setRunInfo( res.run || null );
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
		},
		[ pair, notify ]
	);

	useEffect( () => {
		loadRuns();
	}, [ loadRuns ] );

	const selectedRefs = Object.keys( selected ).filter(
		( k ) => selected[ k ]
	);

	const bulk = async ( path, data, label ) => {
		setBusy( label );
		try {
			const res = await apiFetch( {
				path,
				method: 'POST',
				data: { source: pair.source, target: pair.target, ...data },
			} );
			notify(
				'success',
				res.release
					? sprintf(
							/* translators: 1: release uid, 2: object count */
							__(
								'Release %1$s created from %2$d object(s); approve it from Releases.',
								'dbvc'
							),
							res.release.release_uid,
							res.promoted
					  )
					: sprintf(
							/* translators: %d: number of items */
							__( '%d item(s) updated.', 'dbvc' ),
							( res.items || [] ).length
					  )
			);
			await loadRun( run );
			await loadRuns();
			onChanged();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const purge = async ( dryRun ) => {
		setBusy( 'purge' );
		try {
			const res = await apiFetch( {
				path: 'agency/change-report-purge',
				method: 'POST',
				data: { dry_run: dryRun },
			} );
			setPurgePreview( res );
			if ( ! dryRun ) {
				notify(
					'success',
					sprintf(
						/* translators: %d: number of releases */
						__( 'Purged %d report release(s).', 'dbvc' ),
						res.purged
					)
				);
				setPurgePreview( null );
				await loadRuns();
			}
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	return (
		<div className="dbvc-ce-console">
			<div className="dbvc-tools-panel">
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Runs', 'dbvc' ) }</h2>
					<span className="dbvc-ce-asof">
						{ __(
							'One row per completed check; the newest 20 are kept per pair.',
							'dbvc'
						) }
					</span>
				</div>
				{ runs.length === 0 ? (
					<p className="dbvc-ce-empty">
						{ __( 'No completed runs yet.', 'dbvc' ) }
					</p>
				) : (
					<table className="widefat striped">
						<thead>
							<tr>
								<th>{ __( 'Run', 'dbvc' ) }</th>
								<th>{ __( 'State', 'dbvc' ) }</th>
								<th className="num">
									{ __( 'Objects', 'dbvc' ) }
								</th>
								<th>
									{ __(
										'New / changed / removed / conflict / local-only',
										'dbvc'
									) }
								</th>
								<th>{ __( 'Values', 'dbvc' ) }</th>
								<th>{ __( 'Generated', 'dbvc' ) }</th>
							</tr>
						</thead>
						<tbody>
							{ runs.map( ( r ) => (
								<tr
									key={ r.report_uid }
									aria-selected={ run === r.report_uid }
								>
									<td>
										<button
											type="button"
											className="dbvc-ce-linkbtn"
											onClick={ () =>
												loadRun(
													run === r.report_uid
														? ''
														: r.report_uid
												)
											}
										>
											<code>{ r.report_uid }</code>
										</button>
									</td>
									<td>
										<Badge
											state={
												r.state === 'ready'
													? 'complete'
													: r.state
											}
										/>
									</td>
									<td className="num">{ r.items }</td>
									<td className="num">
										{ r.created } / { r.updated } /{ ' ' }
										{ r.removed } / { r.conflict } /{ ' ' }
										{ r.local_only }
									</td>
									<td>{ r.values }</td>
									<td className="subtle">
										{ relative( r.generated_at ) }
									</td>
								</tr>
							) ) }
						</tbody>
					</table>
				) }
			</div>
			{ run && (
				<div className="dbvc-tools-panel" style={ { marginTop: 16 } }>
					<div className="dbvc-ce-panel__head">
						<h2>
							{ __( 'Objects in', 'dbvc' ) } <code>{ run }</code>
						</h2>
						<span className="dbvc-ce-asof">
							{ runInfo && runInfo.snapshot === false
								? __(
										'Recorded before per-run history: showing the live rows still stamped with this run.',
										'dbvc'
								  )
								: __(
										'As this run recorded them; decisions are current.',
										'dbvc'
								  ) }
						</span>
					</div>
					<table className="widefat striped">
						<thead>
							<tr>
								<th style={ { width: 24 } } />
								<th>{ __( 'Object', 'dbvc' ) }</th>
								<th>{ __( 'Label', 'dbvc' ) }</th>
								<th className="num">
									{ __( 'Fields', 'dbvc' ) }
								</th>
								<th>{ __( 'Dry run', 'dbvc' ) }</th>
								<th>{ __( 'Decision', 'dbvc' ) }</th>
							</tr>
						</thead>
						<tbody>
							{ items.map( ( item ) => {
								const ref = changeItemRef( item );
								return (
									<tr
										key={ ref }
										aria-selected={ !! selected[ ref ] }
									>
										<td>
											<input
												type="checkbox"
												aria-label={ ref }
												checked={ !! selected[ ref ] }
												disabled={ ! item.operation }
												onChange={ ( e ) =>
													setSelected( {
														...selected,
														[ ref ]:
															e.target.checked,
													} )
												}
											/>
										</td>
										<td>
											<span className="obj">
												{ item.display_name ||
													item.instance_uid }
											</span>
											<code>{ ref }</code>
										</td>
										<td>
											<span
												className={ `dbvc-badge dbvc-badge--${
													CHANGE_LABEL_TONE[
														item.label
													] || 'neutral'
												}` }
											>
												{ item.label_text ||
													item.label }
											</span>
										</td>
										<td className="num">
											{ item.path_count }
										</td>
										<td>
											{ item.receipt_outcome ? (
												<Badge
													state={
														item.receipt_outcome
													}
												/>
											) : (
												<span className="subtle">
													—
												</span>
											) }
										</td>
										<td>{ changeDecisionCell( item ) }</td>
									</tr>
								);
							} ) }
						</tbody>
					</table>
					{ selectedRefs.length > 0 && (
						<div className="dbvc-ce-composer">
							<strong>
								{ sprintf(
									/* translators: %d: number of selected objects */
									__( '%d selected', 'dbvc' ),
									selectedRefs.length
								) }
							</strong>
							<div className="dbvc-ce__actions">
								<button
									type="button"
									className="btn btn--small"
									disabled={ !! busy }
									onClick={ () =>
										bulk(
											'agency/change-report-decide',
											{
												items: selectedRefs,
												decision: 'reconciled',
											},
											'done'
										)
									}
								>
									{ __( 'Done', 'dbvc' ) }
								</button>
								<button
									type="button"
									className="btn btn--small btn--ghost"
									disabled={ !! busy }
									onClick={ () =>
										bulk(
											'agency/change-report-decide',
											{
												items: selectedRefs,
												decision: 'ignored',
											},
											'ignore'
										)
									}
								>
									{ __( 'Leave it', 'dbvc' ) }
								</button>
								<button
									type="button"
									className="btn btn--small btn--ghost"
									disabled={ !! busy }
									onClick={ () =>
										bulk(
											'agency/change-report-decide',
											{
												items: selectedRefs,
												decision: 'clear',
											},
											'clear'
										)
									}
								>
									{ __( 'Reopen', 'dbvc' ) }
								</button>
								<button
									type="button"
									className="btn btn--small btn--primary"
									disabled={ !! busy }
									onClick={ () =>
										bulk(
											'agency/change-report-promote',
											{ items: selectedRefs },
											'promote'
										)
									}
								>
									{ sprintf(
										/* translators: %d: number of selected objects */
										__(
											'Create release from %d object(s)',
											'dbvc'
										),
										selectedRefs.length
									) }
								</button>
							</div>
						</div>
					) }
				</div>
			) }
			<div className="dbvc-tools-panel" style={ { marginTop: 16 } }>
				<div className="dbvc-ce-panel__head">
					<h2>{ __( 'Retention', 'dbvc' ) }</h2>
					<span className="dbvc-ce-asof">
						{ __(
							'Report releases older than 7 days whose report exists are purged (release, payloads, dry runs); the report and its items stay.',
							'dbvc'
						) }
					</span>
				</div>
				<div className="dbvc-ce-actions">
					<button
						type="button"
						className="btn btn--small btn--ghost"
						disabled={ !! busy }
						onClick={ () => purge( true ) }
					>
						{ __( 'Preview purge', 'dbvc' ) }
					</button>
					{ purgePreview && (
						<>
							<span className="dbvc-ce-muted">
								{ sprintf(
									/* translators: 1: purgeable count, 2: kept count */
									__(
										'%1$d purgeable · %2$d kept because their report never completed',
										'dbvc'
									),
									purgePreview.purgeable,
									purgePreview.kept_without_report
								) }
							</span>
							{ purgePreview.purgeable > 0 && (
								<button
									type="button"
									className="btn btn--small btn--danger"
									disabled={ !! busy }
									onClick={ () => purge( false ) }
								>
									{ __( 'Purge now', 'dbvc' ) }
								</button>
							) }
						</>
					) }
				</div>
			</div>
		</div>
	);
}

function Changes( { notify, onSync } ) {
	const [ policies, setPolicies ] = useState( null );
	const [ pair, setPair ] = useState( null );
	const [ inbox, setInbox ] = useState( null );
	const [ loading, setLoading ] = useState( true );
	const [ busy, setBusy ] = useState( '' );
	const [ showHandled, setShowHandled ] = useState( false );
	const [ console, setConsole ] = useState( false );
	const [ lastSeen, setLastSeen ] = useState( '' );

	const loadPolicies = useCallback( async () => {
		try {
			const res = await apiFetch( {
				path: 'agency/sync-policies?limit=200',
			} );
			const report = ( res.policies || [] ).filter(
				( p ) => p.mode === 'report'
			);
			setPolicies( report );
			setPair( ( current ) => {
				if (
					current &&
					report.some(
						( p ) =>
							p.source_environment_id === current.source &&
							p.target_environment_id === current.target
					)
				) {
					return current;
				}
				return report.length
					? {
							source: report[ 0 ].source_environment_id,
							target: report[ 0 ].target_environment_id,
					  }
					: null;
			} );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
			setPolicies( [] );
		}
	}, [ notify ] );

	const loadInbox = useCallback( async () => {
		if ( ! pair ) {
			setInbox( null );
			setLoading( false );
			return;
		}
		setLoading( true );
		try {
			const res = await apiFetch( {
				path: `agency/change-report?source=${ encodeURIComponent(
					pair.source
				) }&target=${ encodeURIComponent(
					pair.target
				) }&handled_limit=50`,
			} );
			setInbox( res );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setLoading( false );
	}, [ pair, notify ] );

	useEffect( () => {
		loadPolicies();
	}, [ loadPolicies ] );

	useEffect( () => {
		loadInbox();
	}, [ loadInbox ] );

	useEffect( () => {
		if ( ! pair ) {
			return;
		}
		try {
			const key = `dbvc-ce-changes-seen:${ pair.source }>${ pair.target }`;
			setLastSeen( window.localStorage.getItem( key ) || '' );
			window.localStorage.setItem( key, new Date().toISOString() );
		} catch ( e ) {
			// Browser storage is a convenience only.
		}
	}, [ pair ] );

	const decide = async ( item, decision, extra = {} ) => {
		const ref = changeItemRef( item );
		setBusy( ref );
		try {
			await apiFetch( {
				path: 'agency/change-report-decide',
				method: 'POST',
				data: {
					source: pair.source,
					target: pair.target,
					items: [ ref ],
					decision,
					...extra,
				},
			} );
			notify( 'success', changeDecisionToast( decision ) );
			await loadInbox();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const checkNow = async () => {
		setBusy( 'check' );
		try {
			const res = await apiFetch( {
				path: 'agency/sync-advance',
				method: 'POST',
				data: { source: pair.source, target: pair.target },
			} );
			notify(
				'success',
				sprintf(
					/* translators: %s: reconcile phase */
					__( 'Check: %s.', 'dbvc' ),
					String( res.note || '' ).replace( /_/g, ' ' )
				)
			);
			await loadInbox();
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
		setBusy( '' );
	};

	const copyMarkdown = async ( item ) => {
		try {
			const res = await apiFetch( {
				path: `agency/change-report?source=${ encodeURIComponent(
					pair.source
				) }&target=${ encodeURIComponent(
					pair.target
				) }&format=markdown&handled_limit=0`,
			} );
			let text = res.markdown || '';
			if ( item ) {
				const ref = changeItemRef( item );
				const block = text
					.split( '\n- **' )
					.find(
						( b ) =>
							b.includes( `(${ item.domain })` ) &&
							b.startsWith(
								item.display_name || item.instance_uid
							)
					);
				text = block
					? `- **${ block }`
					: `${ item.display_name || item.instance_uid } (${ ref })`;
			}
			await window.navigator.clipboard.writeText( text );
			notify( 'success', __( 'Copied as Markdown.', 'dbvc' ) );
		} catch ( err ) {
			notify( 'error', errorMessage( err ) );
		}
	};

	if ( policies === null ) {
		return <p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>;
	}

	if ( policies.length === 0 ) {
		return (
			<div className="dbvc-ce dbvc-ce-inbox">
				<div className="dbvc-tools-panel dbvc-ce-quiet">
					<h2>{ __( 'No pair is being watched yet', 'dbvc' ) }</h2>
					<p className="dbvc-ce-muted">
						{ __(
							'Set a sync policy to "report only" for the pair you edit on (staging) and the copy you keep up to date (LocalWP). Each pass then lists what changed here, object by object. Nothing is ever applied.',
							'dbvc'
						) }
					</p>
					<button
						type="button"
						className="btn btn--primary"
						onClick={ onSync }
					>
						{ __( 'Set up in Sync', 'dbvc' ) }
					</button>
				</div>
			</div>
		);
	}

	const status = inbox ? changeStatusText( inbox.status ) : null;
	const items = inbox ? inbox.items : [];
	const needs = items.filter( ( i ) => i.needs_look );
	const info = items.filter( ( i ) => ! i.needs_look );
	const newSince = lastSeen
		? items.filter(
				( i ) =>
					new Date(
						i.changed_at.replace( ' ', 'T' ) + 'Z'
					).getTime() > new Date( lastSeen ).getTime()
		  ).length
		: 0;

	return (
		<div className="dbvc-ce dbvc-ce-inbox">
			<div className="dbvc-ce-panel__head">
				<div>
					<h2>{ __( 'Site Changes', 'dbvc' ) }</h2>
					{ status && (
						<div className="dbvc-ce-status">
							<span
								className={ `dbvc-ce-status__dot dbvc-ce-status__dot--${ status.tone }` }
							/>
							<span>{ status.text }</span>
						</div>
					) }
				</div>
				<span className="spacer" />
				{ policies.length > 1 && (
					<select
						aria-label={ __( 'Pair', 'dbvc' ) }
						value={
							pair ? `${ pair.source }>${ pair.target }` : ''
						}
						onChange={ ( e ) => {
							const [ source, target ] =
								e.target.value.split( '>' );
							setPair( { source, target } );
						} }
					>
						{ policies.map( ( p ) => (
							<option
								key={ p.sync_policy_id }
								value={ `${ p.source_environment_id }>${ p.target_environment_id }` }
							>
								{ p.source_environment_id } →{ ' ' }
								{ p.target_environment_id }
							</option>
						) ) }
					</select>
				) }
				{ policies.length === 1 && pair && (
					<span className="dbvc-ce-muted">
						{ pair.source } → { pair.target }
					</span>
				) }
				<button
					type="button"
					className="btn btn--small btn--ghost"
					disabled={ busy === 'check' }
					aria-busy={ busy === 'check' }
					onClick={ checkNow }
				>
					{ busy === 'check'
						? __( 'Checking…', 'dbvc' )
						: __( 'Check now', 'dbvc' ) }
				</button>
				<button
					type="button"
					className="btn btn--small btn--ghost"
					onClick={ () => copyMarkdown( null ) }
					disabled={ ! inbox }
				>
					{ __( 'Copy as Markdown', 'dbvc' ) }
				</button>
				<button
					type="button"
					className="btn btn--small"
					aria-pressed={ console }
					onClick={ () => setConsole( ! console ) }
				>
					{ console
						? __( 'Simple view', 'dbvc' )
						: __( 'Full console', 'dbvc' ) }
				</button>
			</div>

			{ console && pair && (
				<ChangesConsole
					pair={ pair }
					notify={ notify }
					onChanged={ loadInbox }
				/>
			) }

			{ ! console && loading && ! inbox && (
				<p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>
			) }
			{ ! console && inbox && (
				<>
					{ inbox.status.mode === 'report' &&
						! inbox.status.enabled && (
							<div className="dbvc-inline-notice dbvc-inline-notice--warning">
								<p>
									{ __(
										'Watching is paused for this pair. Enable the policy in Sync to resume.',
										'dbvc'
									) }
								</p>
							</div>
						) }
					{ items.length === 0 ? (
						<div className="dbvc-tools-panel dbvc-ce-quiet">
							<div
								className="dbvc-ce-quiet__big"
								aria-hidden="true"
							>
								☕
							</div>
							<h2>{ __( 'Nothing new', 'dbvc' ) }</h2>
							<p className="dbvc-ce-muted">
								{ inbox.summary.since
									? sprintf(
											/* translators: %s: relative time */
											__( 'Last check %s.', 'dbvc' ),
											relative( inbox.summary.since )
									  )
									: __(
											'No completed check yet. Edits on staging show up here within the hour.',
											'dbvc'
									  ) }
							</p>
						</div>
					) : (
						<>
							<p className="dbvc-ce-lede">
								{ inbox.summary.text }
								{ inbox.summary.since
									? ` ${ sprintf(
											/* translators: %s: relative time */
											__( 'Last check %s.', 'dbvc' ),
											relative( inbox.summary.since )
									  ) }`
									: '' }
							</p>
							{ newSince > 0 && (
								<p className="dbvc-ce-newline">
									{ sprintf(
										/* translators: %d: number of new items */
										_n(
											'%d new since you last looked',
											'%d new since you last looked',
											newSince,
											'dbvc'
										),
										newSince
									) }
								</p>
							) }
							{ needs.length > 0 && (
								<>
									<h3 className="dbvc-ce-day">
										{ __( 'Needs a look', 'dbvc' ) }
									</h3>
									{ needs.map( ( item ) => (
										<ChangeCard
											key={ changeItemRef( item ) }
											item={ item }
											busy={ busy }
											onDecide={ decide }
											onOpen={ copyMarkdown }
										/>
									) ) }
								</>
							) }
							{ info.length > 0 && (
								<>
									<h3 className="dbvc-ce-day">
										{ __( 'Just so you know', 'dbvc' ) }
									</h3>
									{ info.map( ( item ) => (
										<ChangeCard
											key={ changeItemRef( item ) }
											item={ item }
											busy={ busy }
											onDecide={ decide }
											onOpen={ copyMarkdown }
										/>
									) ) }
								</>
							) }
						</>
					) }
					{ inbox.handled.length > 0 && (
						<div className="dbvc-ce-handled">
							<button
								type="button"
								className="dbvc-ce-linkbtn"
								aria-expanded={ showHandled }
								onClick={ () =>
									setShowHandled( ! showHandled )
								}
							>
								{ sprintf(
									/* translators: %d: number of handled items */
									_n(
										'%d handled · show',
										'%d handled · show',
										inbox.handled.length,
										'dbvc'
									),
									inbox.handled.length
								) }
							</button>
							{ showHandled &&
								inbox.handled.map( ( item ) => (
									<ChangeCard
										key={ changeItemRef( item ) }
										item={ item }
										busy={ busy }
										onDecide={ decide }
										onOpen={ copyMarkdown }
									/>
								) ) }
						</div>
					) }
				</>
			) }
		</div>
	);
}

function App() {
	const [ overview, setOverview ] = useState( null );
	const [ loading, setLoading ] = useState( true );
	const [ error, setError ] = useState( null );
	const [ view, setView ] = useState( 'overview' );
	const [ comparePreset, setComparePreset ] = useState( null );
	const [ releasePreset, setReleasePreset ] = useState( null );
	const [ rolloutPreset, setRolloutPreset ] = useState( '' );
	const [ toasts, setToasts ] = useState( [] );
	const [ live, setLive ] = useState( '' );
	const [ running, setRunning ] = useState( '' );

	const notify = useCallback( ( tone, message ) => {
		const id = Date.now() + Math.random();
		setToasts( ( list ) => [ ...list, { id, tone, message } ] );
		setLive( message );
		window.setTimeout(
			() => setToasts( ( list ) => list.filter( ( t ) => t.id !== id ) ),
			8000
		);
	}, [] );

	const load = useCallback( async () => {
		setLoading( true );
		try {
			const data = await apiFetch( { path: 'connected-admin/overview' } );
			setOverview( data );
			setError( null );
		} catch ( err ) {
			setError( err );
		}
		setLoading( false );
	}, [] );

	useEffect( () => {
		load();
	}, [ load ] );

	const runners = useMemo( () => {
		const list = [];
		if ( overview?.roles?.connector ) {
			list.push(
				{
					key: 'process',
					label: __( 'Observe now (process dirty markers)', 'dbvc' ),
					role: 'connector',
				},
				{
					key: 'deliver',
					label: __( 'Deliver outbox now', 'dbvc' ),
					role: 'connector',
				},
				{
					key: 'poll',
					label: __( 'Poll hub inbox now', 'dbvc' ),
					role: 'connector',
				},
				{
					key: 'release',
					label: __( 'Run release work now', 'dbvc' ),
					role: 'connector',
				}
			);
		}
		if ( overview?.roles?.hub ) {
			list.push(
				{
					key: 'route',
					label: __( 'Route pending events (hub)', 'dbvc' ),
					role: 'hub',
				},
				{
					key: 'review_classify',
					label: __( 'Classify review items (hub)', 'dbvc' ),
					role: 'hub',
				}
			);
		}
		return list;
	}, [ overview ] );

	const run = useCallback(
		async ( runner ) => {
			setRunning( runner.label );
			try {
				const path =
					runner.path ||
					( runner.role === 'hub'
						? `agency/${ runner.key.replace( '_', '-' ) }`
						: `connected/run/${ runner.key }` );
				const result = await apiFetch( {
					path,
					method: 'POST',
					data: runner.data || {},
				} );
				const summary = Object.entries( result || {} )
					.filter(
						( [ k, v ] ) =>
							[ 'number', 'string', 'boolean' ].includes(
								typeof v
							) &&
							! [
								'context',
								'started_at',
								'finished_at',
								'error',
							].includes( k ) &&
							v !== null &&
							v !== ''
					)
					.slice( 0, 8 )
					.map( ( [ k, v ] ) => `${ k }: ${ v }` )
					.join( ' · ' );
				notify(
					result && result.blocked ? 'warning' : 'success',
					`${ runner.label } — ${ summary || __( 'done', 'dbvc' ) }${
						result && result.blocked
							? ` · ${ __( 'blocked', 'dbvc' ) }: ${
									result.blocked
							  }`
							: ''
					}`
				);
				if ( typeof runner.after === 'function' ) {
					await runner.after();
				}
				load();
			} catch ( err ) {
				notify( 'error', errorMessage( err ) );
			}
			setRunning( '' );
		},
		[ load, notify ]
	);

	const sections = [
		{ key: 'overview', label: __( 'Overview', 'dbvc' ) },
		...( overview?.roles?.hub
			? [
					{ key: 'fleet', label: __( 'Fleet', 'dbvc' ) },
					{ key: 'changes', label: __( 'Site Changes', 'dbvc' ) },
					{
						key: 'environments',
						label: __( 'Environments', 'dbvc' ),
					},
					{
						key: 'subscriptions',
						label: __( 'Subscriptions', 'dbvc' ),
					},
					{ key: 'sync', label: __( 'Sync', 'dbvc' ) },
					{ key: 'compare', label: __( 'Compare', 'dbvc' ) },
					{ key: 'framework', label: __( 'Framework', 'dbvc' ) },
					{ key: 'publish', label: __( 'Publish', 'dbvc' ) },
					{ key: 'releases', label: __( 'Releases', 'dbvc' ) },
					{ key: 'rollouts', label: __( 'Rollouts', 'dbvc' ) },
					{ key: 'roles', label: __( 'Roles', 'dbvc' ) },
			  ]
			: [] ),
		...( overview?.roles?.connector
			? [ { key: 'activity', label: __( 'Activity', 'dbvc' ) } ]
			: [] ),
		{ key: 'settings', label: __( 'Settings', 'dbvc' ) },
	];

	return (
		<>
			<Header
				overview={ overview }
				loading={ loading }
				onRefresh={ load }
				runners={ runners }
				onRun={ run }
				running={ running }
			/>
			<nav
				className="dbvc-section-nav"
				aria-label={ __( 'Sections', 'dbvc' ) }
			>
				{ sections.map( ( section ) => (
					<button
						key={ section.key }
						type="button"
						aria-current={
							view === section.key ? 'page' : undefined
						}
						onClick={ () => setView( section.key ) }
					>
						{ section.label }
					</button>
				) ) }
			</nav>
			{ error && (
				<div
					className="dbvc-inline-notice dbvc-inline-notice--error"
					role="alert"
				>
					<p>{ errorMessage( error ) }</p>
				</div>
			) }
			{ ! overview && loading && (
				<p className="dbvc-ce-loading">{ __( 'Loading…', 'dbvc' ) }</p>
			) }
			{ overview && view === 'overview' && (
				<>
					{ overview.roles.hub && (
						<HubOverview
							hub={ overview.hub }
							onNavigate={ setView }
						/>
					) }
					{ overview.roles.connector && (
						<div
							style={ { marginTop: overview.roles.hub ? 16 : 0 } }
						>
							<ConnectorOverview
								connector={ overview.connector }
								onRun={ run }
								running={ running }
							/>
						</div>
					) }
				</>
			) }
			{ overview && overview.roles.hub && view === 'fleet' && (
				<Fleet
					notify={ notify }
					onCompare={ ( source ) => {
						setComparePreset( { source } );
						setView( 'compare' );
					} }
				/>
			) }
			{ overview && overview.roles.hub && view === 'environments' && (
				<Environments
					hub={ overview.hub }
					notify={ notify }
					onChanged={ load }
					onCompare={ ( source ) => {
						setComparePreset( { source } );
						setView( 'compare' );
					} }
				/>
			) }
			{ overview && overview.roles.hub && view === 'subscriptions' && (
				<Subscriptions notify={ notify } onChanged={ load } />
			) }
			{ overview && overview.roles.hub && view === 'changes' && (
				<Changes notify={ notify } onSync={ () => setView( 'sync' ) } />
			) }
			{ overview && overview.roles.hub && view === 'sync' && (
				<Sync
					notify={ notify }
					onChanges={ () => setView( 'changes' ) }
				/>
			) }
			{ overview && overview.roles.hub && view === 'compare' && (
				<Compare
					environments={ overview.hub?.environments || [] }
					preset={ comparePreset }
					notify={ notify }
					onChanged={ load }
					onCreatedRelease={ ( uid ) => {
						setReleasePreset( uid );
						setView( 'releases' );
					} }
				/>
			) }
			{ overview && overview.roles.hub && view === 'framework' && (
				<Framework
					environments={ overview.hub?.environments || [] }
					notify={ notify }
					onChanged={ load }
				/>
			) }
			{ overview && overview.roles.hub && view === 'publish' && (
				<Publish notify={ notify } onChanged={ load } />
			) }
			{ overview && overview.roles.hub && view === 'releases' && (
				<Releases
					environments={ overview.hub?.environments || [] }
					preset={ releasePreset }
					notify={ notify }
					onChanged={ load }
					onRollout={ ( uid ) => {
						setRolloutPreset( uid );
						setView( 'rollouts' );
					} }
				/>
			) }
			{ overview && overview.roles.hub && view === 'rollouts' && (
				<Rollouts
					environments={ overview.hub?.environments || [] }
					preset={ rolloutPreset }
					notify={ notify }
					onChanged={ load }
				/>
			) }
			{ overview && overview.roles.hub && view === 'roles' && (
				<Roles notify={ notify } onChanged={ load } />
			) }
			{ overview && overview.roles.connector && view === 'activity' && (
				<ConnectorActivity
					connector={ overview.connector }
					notify={ notify }
					onRun={ run }
					running={ running }
				/>
			) }
			{ overview && view === 'settings' && (
				<Settings
					overview={ overview }
					onSaved={ load }
					notify={ notify }
				/>
			) }
			{ overview && view === 'settings' && overview.roles.connector && (
				<ConfigImport notify={ notify } onApplied={ load } />
			) }
			<div className="dbvc-ce-live" aria-live="polite" role="status">
				{ live }
			</div>
			<div className="dbvc-ce-toast" aria-hidden={ toasts.length === 0 }>
				{ toasts.map( ( toast ) => (
					<div
						key={ toast.id }
						className={ `dbvc-inline-notice dbvc-inline-notice--${ toast.tone }` }
					>
						<p>{ toast.message }</p>
					</div>
				) ) }
			</div>
		</>
	);
}

const mount = document.getElementById( 'dbvc-connected-app' );
if ( mount ) {
	createRoot( mount ).render( <App /> );
}
