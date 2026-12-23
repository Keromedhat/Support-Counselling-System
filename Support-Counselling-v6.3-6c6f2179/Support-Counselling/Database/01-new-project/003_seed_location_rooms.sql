-- =====================================================================
-- Center Management System  |  003_seed_location_rooms.sql
-- One location, 3 rooms, open 7 days a week.
-- Rename the location / rooms from the dashboard whenever you like.
-- =====================================================================
insert into core.locations (name) values ('المركز');

insert into core.rooms (location_id, name)
select l.id, r.name
from core.locations l,
     (values ('غرفة 1'), ('غرفة 2'), ('غرفة 3')) as r(name)
where l.name = 'المركز';
