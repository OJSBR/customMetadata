/**
 * @file cypress/tests/functional/CustomMetadata.cy.js
 *
 * Copyright (c) 2026 OJSBR (https://ojsbr.com)
 * Distributed under the GNU GPL v3. For full terms see the file docs/COPYING.
 *
 * Functional tests, on OJS and OMP: the field definitions are saved from the
 * plugin settings, the fields they declare appear on the publication Metadata tab
 * and keep what the editor saves there, and a field kept for the editors is
 * read-only for an author, whose change to it the publication API refuses.
 *
 * Parameters (--env): contextPath, adminUser, adminPassword, authorUser and
 * authorPassword (captcha on login must be off for the run) and submissionId (a
 * submission whose current publication can be edited; default 1). The defaults
 * match the data set of PKP's continuous integration (zzedd is an author in the
 * data of OJS and OMP, with a submitted submission whose title starts with
 * authorSubmittedTitle), and the first test enables the plugin when it is off. The
 * author also works on a submission of their own, made by the spec and deleted at
 * the end. Selectors use ids and names, so the spec runs in any language. The
 * definitions and the values touched are put back at the end.
 */

describe('Custom Metadata plugin', function() {
	const contextPath = Cypress.env('contextPath') || 'publicknowledge';
	const adminUser = Cypress.env('adminUser') || 'admin';
	const adminPassword = Cypress.env('adminPassword') || 'admin';
	const submissionId = Cypress.env('submissionId') || 1;
	const authorUser = Cypress.env('authorUser') || 'zzedd';
	const authorPassword = Cypress.env('authorPassword') || 'zzeddzzedd';

	const rowName = 'custommetadataplugin';
	const settingsForm = 'form[id="customMetadataSettingsForm"]';
	const definition = settingsForm + ' textarea[name="customFieldsDefinition"]';
	const field = (key) => '[id="metadata-' + key + '-control"]';
	const testDefinition = "# review test\ntitle | Title again | text\nreviewIsbn | Review ISBN | text\nreviewIsbn | Repeated | textarea\nreviewNote | Review note | textarea | | editors";
	// The same fields with no column for the editors: the counter-check.
	const openDefinition = testDefinition.replace(' | | editors', '');
	let original = null;

	// ---- OJSBR spec helpers (padrão v2): work on OJS/OMP 3.3, 3.4 and 3.5 and in PKP's CI ----

	const pageUrl = (path) => '/index.php/' + contextPath + (path ? '/' + path : '');

	// Same as PKP's cy.waitJQuery(), which the support files of OJS 3.3 test sites may lack.
	// The Plugins tab can keep requests open for a while (the plugin gallery), hence the timeout.
	const waitJQuery = () => cy.window().its('jQuery.active', {timeout: 60000}).should('eq', 0);

	// Requests carry the browser's User-Agent: OJS 3.3 drops a session whose agent changes.
	const request = (options) => cy.window({log: false}).then((win) => cy.request(Object.assign(
		{timeout: 90000},
		typeof options === 'string' ? {url: options} : options,
		{headers: Object.assign({'User-Agent': win.navigator.userAgent}, (typeof options === 'string' ? {} : options.headers) || {})}
	)));

	// Signs in through requests (the login page can re-render while it is typed into), then
	// falls back to the form when the session did not stick (OJS 3.3 cookie handling).
	const login = (username, password) => {
		cy.clearCookies();
		request(pageUrl('login')).then((response) => {
			const token = /name="csrfToken" value="([^"]+)"/.exec(response.body)[1];
			// The form posts to the URL with the language: a redirect would turn the POST into a GET.
			const action = /<form[^>]*id="login"[^>]*action="([^"]+)"/.exec(response.body)[1];
			request({method: 'POST', url: action, form: true, body: {csrfToken: token, username: username, password: password}, log: false});
		});
		cy.visit(pageUrl('submissions') + '?reload=' + Date.now());
		cy.get('body').then(($body) => {
			if ($body.find('form#login').length) {
				cy.get('form#login input[name="username"]').type(username, {delay: 0});
				cy.get('form#login input[name="password"]').type(password, {delay: 0, log: false});
				cy.get('form#login').submit();
				cy.get('form#login', {timeout: 30000}).should('not.exist');
			}
		});
	};

	// REST API calls made from the page itself, so they carry the browser's own session.
	const api = (path, options = {}) => cy.window({log: false}).then((win) => cy.wrap(
		win.fetch(path, Object.assign({credentials: 'same-origin'}, options)).then((response) => {
			if (!response.ok) {
				return response.text().then((text) => {
					throw new Error(path + ' answered ' + response.status + ': ' + text.slice(0, 300));
				});
			}
			return response.json();
		}),
		{log: false, timeout: 30000}
	));

	// The website settings page on its Plugins tab (a new query string forces a load). Load it
	// once per test: loading it again while its plugin gallery request is pending stalls the
	// web server of PKP's CI; API calls and settings modals work on the page already open.
	const openPluginsTab = () => {
		cy.visit(pageUrl('management/settings/website') + '?reload=' + Date.now() + '#plugins');
		cy.get('button[id="plugins-button"]', {timeout: 60000}).click();
		cy.get('button[id="plugins-button"]').should('have.attr', 'aria-selected', 'true');
		waitJQuery();
	};

	// Enables the plugin in the grid when it is off (never turns it off).
	const enablePlugin = (rowName) => {
		cy.get('input[id^="select-cell-' + rowName + '-enabled"]', {timeout: 30000}).then(($checkbox) => {
			if (!$checkbox.is(':checked')) {
				cy.wrap($checkbox).click();
				waitJQuery();
			}
		});
		cy.get('input[id^="select-cell-' + rowName + '-enabled"]').should('be.checked');
	};

	// Opens the settings modal from the grid, without reloading the page: a reload right
	// after saving can stall the web server of PKP's CI. The form is fetched each time.
	const openPluginSettings = (rowName, formSelector) => {
		cy.get('a[id*="-row-' + rowName + '-settings-button-"]', {timeout: 30000}).then(($link) => {
			if (!$link.is(':visible')) {
				cy.get('tr[id$="-row-' + rowName + '"] a.show_extras').first().click();
			}
		});
		// The grid may still be animating the extras row: the link is clicked once it exists.
		cy.get('a[id*="-row-' + rowName + '-settings-button-"]').first().click({force: true});
		waitJQuery();
		cy.window().should((win) => {
			expect(win.jQuery(formSelector).data('pkp.handler')).to.exist;
		});
	};

	// ---- end of helpers ----

	const openSettings = () => openPluginSettings(rowName, settingsForm);

	const saveDefinition = (text) => {
		cy.get(definition).invoke('val', text);
		cy.get(settingsForm + ' button[id^="submitFormButton-"]').click({force: true});
		waitJQuery();
		cy.get(settingsForm).should('not.exist');
	};

	// OMP 3.4 opens the workflow page with Publication > Metadata tabs; OMP 3.5
	// opens the submission in the editorial dashboard, on the menu item asked for.
	const openMetadata = () => {
		cy.visit(pageUrl('workflow/access/' + submissionId) + '?reload=' + Date.now());
		cy.get('button[id="publication-button"], .pkpWorkspace, [class*="SideMenu"], nav', {timeout: 60000});
		cy.location('pathname').then((pathname) => {
			if (pathname.includes('/dashboard/')) {
				cy.visit(pageUrl('dashboard/editorial') + '?workflowSubmissionId=' + submissionId + '&workflowMenuKey=publication_metadata');
			} else {
				cy.get('button[id="publication-button"]').click();
				cy.get('button[id="metadata-button"]', {timeout: 30000}).click();
			}
		});
		cy.get(field('reviewIsbn'), {timeout: 60000}).scrollIntoView().should('be.visible');
	};

	const saveMetadata = () => {
		// Saved with POST and a method override.
		cy.intercept('**/api/v1/submissions/*/publications/*').as('savePublication');
		cy.get(field('reviewIsbn')).closest('form').find('.pkpFormPage__footer button, button[type="submit"]').last().click();
		cy.wait('@savePublication').its('response.statusCode').should('eq', 200);
	};

	// The first requests to a new server of the CI build its caches and may run its scheduled
	// tasks, which keeps it busy for more than a minute: wait for that once, before the tests.
	before(function() {
		cy.request({url: pageUrl(''), timeout: 180000, failOnStatusCode: false});
	});

	it('Enables the plugin and saves the field definitions', function() {
		login(adminUser, adminPassword);
		openPluginsTab();
		enablePlugin(rowName);
		openSettings();
		cy.get(definition).invoke('val').then((value) => {
			original = value || '';
		});
		saveDefinition(testDefinition);
		openSettings();
		cy.get(definition).should('have.value', testDefinition);
		cy.get(settingsForm + ' p.description').invoke('text').should('match', /\S/).and('not.contain', '##');
	});

	it('Shows only the new, distinct keys on the Metadata tab and saves a value', function() {
		login(adminUser, adminPassword);
		openMetadata();
		cy.get(field('reviewIsbn')).should('have.length', 1).and('match', 'input');
		cy.get(field('reviewNote')).should('have.length', 1).and('match', 'textarea');
		cy.get('[name="reviewIsbn"], [name^="reviewNote"]').should('have.length', 2);
		cy.get('label:contains("Title again"), label:contains("Repeated")').should('have.length', 0);
		cy.get(field('reviewIsbn')).clear().type('978-0-00-000000-0', {delay: 0});
		saveMetadata();
	});

	it('Keeps the saved value', function() {
		login(adminUser, adminPassword);
		openMetadata();
		cy.get(field('reviewIsbn')).should('have.value', '978-0-00-000000-0');
		// Put it back as it was.
		cy.get(field('reviewIsbn')).type('{selectall}{backspace}', {delay: 0}).should('have.value', '');
		saveMetadata();
	});

	// ---- A field kept for the editors, seen from both sides ----

	const apiUrl = (path) => pageUrl('api/v1/' + path);
	// A submission the author makes in the spec, still in the wizard (the author may
	// change its metadata), and one of the author's that is already submitted (the core
	// serves the Metadata form of a submitted submission only).
	let authorSubmission = null;
	let submittedSubmission = null;

	// A call of the REST API from the page, with the session and the CSRF token of
	// whoever is signed in; resolves to the status and the body, whatever the status.
	const call = (method, path, body) => cy.window({log: false}).then((win) => cy.wrap(
		win.fetch(apiUrl(path), {
			method: method,
			credentials: 'same-origin',
			headers: {'Content-Type': 'application/json', 'X-Csrf-Token': win.pkp.currentUser.csrfToken},
			body: body === undefined ? undefined : JSON.stringify(body),
		}).then((response) => response.json().then((json) => ({status: response.status, body: json}))),
		{log: false, timeout: 30000}
	));

	const publicationPath = (submission) => 'submissions/' + submission.id + '/publications/' + submission.currentPublicationId;

	// The fields of the Metadata form as the API builds it for whoever is signed in.
	const metadataFields = (submission) => call('GET', publicationPath(submission) + '/_components/metadata').then((response) => {
		expect(response.status, JSON.stringify(response.body)).to.eq(200);
		const fields = {};
		response.body.fields.forEach((field) => {
			fields[field.name] = field;
		});
		return fields;
	});

	const storedNote = () => call('GET', publicationPath(authorSubmission)).then((response) => {
		expect(response.status).to.eq(200);
		return response.body.reviewNote;
	});

	it('Lets an author make a submission of their own', function() {
		// Read as an editor: the section of OJS (a new author account cannot list them)
		// and the submission the author already has in the data set.
		login(adminUser, adminPassword);
		const submittedTitle = Cypress.env('authorSubmittedTitle') || 'Transformative Impact of AI Tools';
		call('GET', 'submissions?count=1&searchPhrase=' + encodeURIComponent(submittedTitle)).then((response) => {
			expect(response.body.items, 'a submitted submission of ' + authorUser).to.have.length(1);
			submittedSubmission = response.body.items[0];
		});
		cy.get('meta[name="generator"]').invoke('attr', 'content').then((generator) => {
			const body = {locale: 'en'};
			const ready = /Open Journal Systems/.test(generator)
				? call('GET', 'sections?count=1').then((response) => {
					body.sectionId = response.body.items[0].id;
				})
				: cy.wrap(null);
			ready.then(() => {
				login(authorUser, authorPassword);
				call('POST', 'submissions', body).then((response) => {
					expect(response.status, JSON.stringify(response.body)).to.eq(200);
					authorSubmission = response.body;
				});
			});
		});
	});

	it('Shows the field of the editors read-only to the author and refuses a change to it', function() {
		login(authorUser, authorPassword);
		metadataFields(submittedSubmission).then((fields) => {
			expect(fields.reviewIsbn.component).to.eq('field-text');
			expect(fields.reviewNote.component).to.eq('field-html');
		});
		call('PUT', publicationPath(authorSubmission), {reviewIsbn: 'author-isbn'}).its('status').should('eq', 200);
		call('PUT', publicationPath(authorSubmission), {reviewNote: 'Changed by the author'}).then((response) => {
			expect(response.status).to.eq(400);
			expect(response.body).to.have.property('reviewNote');
		});
		storedNote().should('be.oneOf', [null, undefined, '']);
	});

	it('Lets the editor fill the field of the editors', function() {
		login(adminUser, adminPassword);
		metadataFields(submittedSubmission).its('reviewNote.component').should('eq', 'field-textarea');
		call('PUT', publicationPath(authorSubmission), {reviewNote: 'Note <b>of</b> the editor'}).its('status').should('eq', 200);
		call('PUT', publicationPath(submittedSubmission), {reviewNote: 'Note <b>of</b> the editor'}).its('status').should('eq', 200);
		storedNote().should('eq', 'Note <b>of</b> the editor');
		call('GET', publicationPath(authorSubmission)).its('body.reviewIsbn').should('eq', 'author-isbn');
	});

	it('Shows the editor\'s value to the author, who can send it back unchanged but not change it', function() {
		login(authorUser, authorPassword);
		metadataFields(submittedSubmission).then((fields) => {
			expect(fields.reviewNote.component).to.eq('field-html');
			expect(fields.reviewNote.description).to.contain('Note &lt;b&gt;of&lt;/b&gt; the editor');
		});
		call('PUT', publicationPath(authorSubmission), {reviewNote: 'Note <b>of</b> the editor', reviewIsbn: 'author-isbn-2'}).its('status').should('eq', 200);
		call('PUT', publicationPath(authorSubmission), {reviewNote: ''}).its('status').should('eq', 400);
		storedNote().should('eq', 'Note <b>of</b> the editor');
		call('GET', publicationPath(authorSubmission)).its('body.reviewIsbn').should('eq', 'author-isbn-2');
	});

	it('Counter-check: without the fifth column the author edits it', function() {
		login(adminUser, adminPassword);
		openPluginsTab();
		openSettings();
		saveDefinition(openDefinition);
		login(authorUser, authorPassword);
		metadataFields(submittedSubmission).its('reviewNote.component').should('eq', 'field-textarea');
		call('PUT', publicationPath(authorSubmission), {reviewNote: 'Changed by the author'}).its('status').should('eq', 200);
		storedNote().should('eq', 'Changed by the author');
	});

	it('Deletes the submission of the author and puts the definitions back', function() {
		login(adminUser, adminPassword);
		if (submittedSubmission) {
			call('PUT', publicationPath(submittedSubmission), {reviewNote: null}).its('status').should('eq', 200);
		}
		if (authorSubmission) {
			call('DELETE', 'submissions/' + authorSubmission.id).its('status').should('eq', 200);
		}
		if (original === null) {
			return;
		}
		openPluginsTab();
		openSettings();
		saveDefinition(original);
	});
});
