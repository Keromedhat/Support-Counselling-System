"""Import supplied counselor profiles through a signed-in Supabase admin account."""
import argparse
import datetime as dt
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parent
BUCKET = 'center-counselor-photos'

def project_url(raw):
    raw = raw.strip().strip('"').strip("'")
    parts = urllib.parse.urlsplit(raw)
    if parts.scheme != 'https' or not parts.hostname or parts.username or parts.password:
        raise ValueError('Enter the HTTPS Supabase project URL, e.g. https://PROJECT.supabase.co')
    if parts.hostname.lower() in ('supabase.com', 'www.supabase.com', 'app.supabase.com'):
        raise ValueError('Use the Project URL from Settings → API, not the Supabase dashboard URL.')
    path = parts.path.rstrip('/')
    if path and not re.match(r'^/(rest|auth|storage|functions)/v1(?:/|$)', path, re.I):
        raise ValueError('Unexpected URL path. Enter the project base URL only, e.g. https://PROJECT.supabase.co')
    return urllib.parse.urlunsplit(('https', parts.netloc, '', '', ''))

def norm(value):
    value = unicodedata.normalize('NFKC', value or '')
    value = re.sub(r'[\u064b-\u065f\u0670ـ]', '', value)
    # يتجاهل لقب "د/" أو "د." في بداية الاسم، فيتطابق الاسم بلقب أو بدونه.
    value = re.sub(r'^\s*د\s*[/.]\s*', '', value)
    return ' '.join(value.translate(str.maketrans('أإآىة', 'ااايه')).split())

def price_for(name):
    n = norm(name)
    special = ['شيرين', 'شيرين جلال', 'مختاره', 'مختاره فوزي', 'مختاره فوزي عطالله']
    return 200 if n in {norm(x) for x in special} else 150

class API:
    def __init__(self, url, key):
        self.url = url.rstrip('/')
        self.key = key
        self.token = None
    def request(self, method, path, data=None, schema=None, binary=False, content_type=None):
        headers = {'apikey': self.key}
        if self.token:
            headers['Authorization'] = 'Bearer ' + self.token
        if schema:
            headers.update({'Accept-Profile': schema, 'Content-Profile': schema,
                            'Prefer': 'return=representation'})
        if data is not None:
            if binary:
                headers['Content-Type'] = content_type or 'application/octet-stream'
            else:
                headers['Content-Type'] = 'application/json'
                data = json.dumps(data, ensure_ascii=False).encode('utf-8')
        req = urllib.request.Request(self.url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as response:
                body = response.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            detail = e.read().decode('utf-8', 'replace')[:500]
            raise RuntimeError(f'{method} {path.split("?")[0]} — HTTP {e.code}: {detail}') from e
    def login(self, email, password):
        result = self.request('POST', '/auth/v1/token?grant_type=password',
                              {'email': email, 'password': password})
        self.token = result['access_token']
        return result['user']['id']
    def rows(self, table, query):
        rows = []
        while True:
            batch = self.request('GET', '/rest/v1/' + table + '?' + query +
                                 '&limit=500&offset=' + str(len(rows)), schema='core')
            rows.extend(batch)
            if len(batch) < 500:
                return rows
    def insert(self, table, data):
        return self.request('POST', '/rest/v1/' + table, data, schema='core')
    def update(self, table, row_id, data):
        return self.request('PATCH', '/rest/v1/' + table + '?id=eq.' + row_id, data, schema='core')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--check', action='store_true', help='Read live data and show a plan')
    modes.add_argument('--apply', action='store_true', help='Review and apply the plan')
    parser.add_argument('--date', default=dt.date.today().isoformat(), help='Price effective date YYYY-MM-DD')
    args = parser.parse_args()
    dt.date.fromisoformat(args.date)
    records = json.loads((ROOT / 'counselors.json').read_text(encoding='utf-8'))
    if not (args.check or args.apply):
        print('Local profiles:', len(records))
        for r in records:
            print(r['name'], '|', price_for(r['name']), 'EGP/hour')
        print('Use --check to compare with Supabase or --apply to review and import.')
        return
    url = os.environ.get('SUPABASE_URL') or input('Supabase project URL: ').strip()
    key = os.environ.get('SUPABASE_ANON_KEY') or getpass.getpass('Public anon/publishable key: ').strip()
    url = project_url(url)
    if not key:
        raise ValueError('A valid HTTPS project URL and public key are required.')
    api = API(url, key)
    user_id = api.login(input('Admin email: ').strip(), getpass.getpass('Admin password: '))
    admins = api.rows('admins', 'select=id,is_active&auth_user_id=eq.' + user_id + '&order=id')
    if not any(a['is_active'] for a in admins):
        raise RuntimeError('This account is not an active center administrator.')
    people = api.rows('therapists', 'select=id,full_name,description,photo_path,accepts_individual,accepts_couple,is_active&order=id')
    prices = api.rows('therapist_prices', 'select=id,therapist_id,session_type,hourly_price,effective_from&order=id')
    if people is None or prices is None:
        raise RuntimeError('Could not read core tables. Check admin access and exposed schemas.')
    plan, used = [], set()
    for record in records:
        names = {norm(n) for n in [record['name'], *record['aliases']]}
        matches = [p for p in people if norm(p['full_name']) in names]
        if len(matches) > 1 or (matches and matches[0]['id'] in used):
            raise RuntimeError('Ambiguous match for ' + record['name'] + '. Resolve duplicate names first.')
        person = matches[0] if matches else None
        if person:
            used.add(person['id'])
        plan.append((record, person))
    for record, person in plan:
        print(('UPDATE ' + person['full_name']) if person else ('CREATE ' + record['name']))
    print('Prices for ALL counselors, for their accepted session types, effective', args.date)
    print('Shereen Galal and Mokhtara Fawzy: 200 EGP/hour; others: 150 EGP/hour.')
    print('Existing bookings and future-dated prices are preserved.')
    if args.check:
        return
    if input('Type APPLY to proceed: ').strip() != 'APPLY':
        print('Cancelled.')
        return
    backup = ROOT / ('backup-' + dt.datetime.now().strftime('%Y%m%d-%H%M%S') + '.json')
    backup.write_text(json.dumps({'therapists': people, 'prices': prices}, ensure_ascii=False, indent=2), encoding='utf-8')
    print('Local backup:', backup)
    for record, person in plan:
        if not person:
            result = api.insert('therapists', {'full_name': record['name'], 'specialty': 'counseling',
                'accepts_individual': True, 'accepts_couple': False, 'is_active': False})
            person = result[0]
            people.append(person)
        photo = ROOT / 'portraits' / record['photo']
        image = photo.read_bytes()
        digest = hashlib.sha256(image).hexdigest()[:16]
        suffix = photo.suffix.lower()
        content_type = {'.png': 'image/png', '.jpg': 'image/jpeg',
                        '.jpeg': 'image/jpeg', '.webp': 'image/webp'}.get(suffix)
        if content_type is None:
            raise ValueError('Unsupported photo type: ' + photo.name)
        object_path = 'imports/' + person['id'] + '-' + digest + suffix
        escaped = urllib.parse.quote(object_path, safe='/')
        # Storage uses its own API. A matching object from a previous run can be reused.
        try:
            api.request('POST', '/storage/v1/object/' + BUCKET + '/' + escaped, image,
                        binary=True, content_type=content_type)
        except RuntimeError as e:
            if '409' not in str(e) and 'Duplicate' not in str(e) and 'already exists' not in str(e):
                raise
        api.update('therapists', person['id'], {'description': record['description'], 'photo_path': object_path})
        print('Imported', record['name'])
    for person in people:
        for session_type, accepted in [('individual', person['accepts_individual']), ('couple', person['accepts_couple'])]:
            if not accepted:
                continue
            value = price_for(person['full_name'])
            existing = [p for p in prices if p['therapist_id'] == person['id'] and
                        p['session_type'] == session_type and p['effective_from'] == args.date]
            if existing:
                if float(existing[0]['hourly_price']) != value:
                    api.update('therapist_prices', existing[0]['id'], {'hourly_price': value,
                               'reason': 'Counselor hourly price update'})
            else:
                api.insert('therapist_prices', {'therapist_id': person['id'], 'session_type': session_type,
                    'hourly_price': value, 'effective_from': args.date, 'reason': 'Counselor hourly price update'})
    print('Import and price updates completed.')

if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, ValueError, OSError, KeyError, IndexError) as error:
        print('Stopped:', error, file=sys.stderr)
        sys.exit(1)
