-- KNF Field Data: the views QGIS uses (made by make_columns.cjs; same text as in supabase_setup.sql).
-- Only rebuilds views. No records are touched. Safe to run more than once.
begin;
-- ---------- typed views ----------
drop view if exists public.v_provenience cascade;
create or replace view public.v_provenience with (security_invoker = on) as
select r.id, r.tbl, s.data->>'sitename' as sitename,
  coalesce(case when r.tbl='excavations' then r.id end, case when p.tbl='excavations' then p.id end, case when gp.tbl='excavations' then gp.id end) as excavation_uuid,
  case when r.tbl='levels' then r.id when p.tbl='levels' then p.id end as level_uuid
from public.records r
left join public.records s on s.id = r.site_id
left join public.records p on p.id = r.parent_id
left join public.records gp on gp.id = p.parent_id;

-- One view per record type, built from this column list (name:type, t=text n=number i=integer b=yes/no).
-- <type>_all includes everything on the server; <type> leaves out anything not finished.
do $do$
declare spec jsonb := '{"sites":["record_kind:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","district:t","site_name:t","temp_name:t","requested_by:t","parish:t","usgsquad:t","site_code:t","project:t","notes:t","inv_status:t","inv_closed_on:t","inv_closed_by:t","inv_summary:t","inv_close_reason:t","quad_code:t","old_code:t","found_by:t","found_count:i"],"excavations":["excavation_type:t","excavation_name:t","seq:i","excavationid:t","transect:t","date:t","crew:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","datum_desc:t","datum_ht_cm:n","datum_elev:n","azimuth:n","positive:b","depthcm:n","depthsterile:n","strata:i","lengthcm:n","widthcm:n","number_of_eu:t","feature:b","dateablematerial:b","not_excavated_reason:t","photos:t","plan_drawing_1:t","profile_drawing_1:t","comments:t","target_e:n","target_n:n","planned:i","target_zone:i","new_site_name:t","site_decision:t","old_excavationid:t","sterile_override:t"],"levels":["excavation_unit:t","levelno:i","levelid:t","top_nw:n","bot_nw:n","top_ne:n","bot_ne:n","top_sw:n","bot_sw:n","top_se:n","bot_se:n","top_c:n","bot_c:n","top_cm:n","excdepth:n","bgscm:n","volume_l:t","excavation_method:t","screen:t","soil_change:b","munsell:t","munsell2:t","soil_texture:t","artifacts:b","field_count:i","feature:b","special_find:b","special_find_desc:t","terminal_level:b","notes:t","soil_sample:b","carbon_sample:b","close_override:t","old_levelid:t"],"bags":["qr:t","bag_no:t","contents:t","field_count:i","date:t","notes:t","lot:t","wall:t"],"features":["featurnumbersite:i","feature_type:t","feature_type_other:t","excavation_unit:t","levelno:i","depth_bgs:n","bottom_bgs:n","length_cm:n","width_cm:n","munsell:t","cultural:t","soil_sample_taken:b","carbon_sample:b","drawn:t","drawing:t","photo:t","description:t","level_id:t","views:t"],"samples":["sample_type:t","sample_number:i","excavation_unit:t","levelno:i","depth:n","lower_bgs:n","material:t","collection:t","volume_l:n","weight:n","feature_no:i","context:t","lab:t","notes:t","qr:t","catalogno:t","sample_context:t","c14_sent:t","c14_lab_no:t","c14_material_dated:t","c14_age:n","c14_sd:n","d13c:n","cal_ranges:t"],"tabulation":["labtech:t","primaryflakect:i","primaryfakewghtg:n","secondaryflakect:i","secondaryflakwght:n","tertiaryflakect:i","tertiaryflakwght:n","shatter:i","shatterwght:n","utlzdflkct:i","utlzdflkwgt:n","corecnt:i","corwght:n","tstcobblect:i","tstcobblewght:n","diagnosticlithicsct:i","diagnosticlithicswght:n","fcrcount:i","fcrwght:n","grndstnct:i","grndstnwght:n","plainsherdct:i","plainsherdwght:n","plnsherdrimct:i","plnsherdrimwght:n","decsherdct:i","decsherdwght:n","decsherdrimct:i","decsherdrimwght:n","diagnosticcermct:i","diagnosticceramwght:n","historicct:i","historicwght:n","debitage_count:t","artifact_count:t","artifactwght:t","notes:t","sandtsherd:i","sandtsherdwght:n","grogtsherd:i","grogtsherdwght:n","shelltsherd:i","shelltsherdwght:n","bonetsherd:i","bonetsherdwght:n","othertsherd:i","othertsherdwght:n"],"lithic_tools":["catalogno:i","labtech:t","tool_type:t","point_type:t","portion:t","material_class:t","sourcing_basis:t","cnt:i","wt:n","mlen:n","maxwid:n","maxthk:n","bladelen:n","bladewid:n","haftlen:n","neckwid:n","neckhgt:n","basewid:n","shoulder2corner:n","flaking_style:t","shoulder:t","stem:t","base:t","notching:t","thinning:t","basal_thinning:b","edge_shape:t","cortex_stage:t","retpcnt:t","color1:t","color2:t","patina:b","heat:b","usewear:b","excavator_damage:b","photo:t","discarded:b","missing:b","comments:t"],"prehistoric_ceramics":["catalogno:i","labtech:t","type_name:t","sherd_type:t","vessel_class:t","cnt:i","wt:n","temper:t","decoration1:t","decoration2:t","paste_color:t","firing_technique:t","completeness:t","condition:t","lip_type:t","orifice_diameter:n","polished:b","excavator_damage:b","discarded:b","missing:b","comments:t"],"exotic_lithics":["tooltype:t","raw_material:t","sourcing_basis:t","heat:b","cnt:i","weight:n","color:t","notes:t"],"ground_stone":["catalog_number:i","artifact_type:t","raw_material:t","texture:t","length:n","width:n","thickness:n","weight:n","photo:t","notes:t"],"historic_artifacts":["catalogn:i","material:t","artifact_type:t","color_1:t","decoration_type:t","cnt:i","weight:n","length:n","width:n","date:t","notes:t"],"flotation":["volomel:n","primaryflakect:i","primaryflakewgt:n","secondaryflakect:i","seconaryflakewgt:n","tertiaryflakect:i","tertiaryflakwgt:n","microlithct:i","microlithwgt:n","shatterct:i","shatterwgt:n","fcrct:i","fcrwgt:n","pottery:i","potterywght:n","sent_for_analysis:b","notes:t"],"subunits":["letter:t","surf_nw:n","surf_ne:n","surf_sw:n","surf_se:n","surf_c:n","parts:t","size_label:t","area_m2:t","opened:t","reason:t","notes:t"],"surffeatures":["sf_no:i","sf_type:t","sf_type_other:t","material:t","condition:t","length_m:n","width_m:n","height_m:n","shape:t","outline_n:i","outline_len_m:n","outline_area_m2:n","excavated_as:t","photo:t","description:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","outline_src:t"],"mappoints":["kind:t","label:t","corner:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","notes:t","local_x:n","local_y:n"],"boxes":["qr:t","box_no:t","location:t","notes:t","box_kind:t","contents_desc:t","packed_by:t","packed_date:t"],"custody":["item_qr:t","item_kind:t","action:t","to_person:t","from_person:t","location:t","box_qr:t","time:t","notes:t"],"daychecks":["date:t","checked_by:t","sites:t","boxes:t","expected_n:i","scanned_n:i","missing_n:i","extra_n:i","notes:t"],"photos":["kind:t","caption:t","path:t","taken_at:t","width:i","height:i","bytes:i"],"historic_tabulation":["labtech:t","plainwhitect:i","plainwhitewght:n","decwhitect:i","decwhitewght:n","pearlwarect:i","pearlwarewght:n","annularwarect:i","annularwarewght:n","handpaintwrct:i","handpaintwrwght:n","transferwrct:i","transferwrwght:n","porcelainct:i","porcelainwght:n","stonewarect:i","stonewarewght:n","otherceramct:i","otherceramwght:n","clearglassct:i","clearglasswght:n","clearglassbottlect:i","clearglassbottwght:n","aquaglassect:i","aquaglasswght:n","greenglassct:i","greenglasswght:n","amberglassct:i","amberglasswght:n","oliveglassct:i","oliveglasswght:n","otherglassct:i","otherglasswght:n","wirenailct:i","wirenailwght:n","cutnailct:i","cutnailwght:n","uidironct:i","uidironwght:n","staplect:i","staplewght:n","othermetalct:i","othermetalwght:n","brickct:i","brickwght:n","cecbuttonct:i","cecbuttonwght:n","leatherct:i","leatherwght:n","bonect:i","bonewght:n","otherhistct:i","otherhistwght:n","hist_count:t","hist_wght:t","notes:t"]}'; t text; cols text;
begin
  for t in select jsonb_object_keys(spec) loop
    select string_agg(case split_part(c, ':', 2)
        when 'i' then format('nullif(r.data->>%L, '''')::numeric::int as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        when 'n' then format('nullif(r.data->>%L, '''')::numeric as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        when 'b' then format('(nullif(r.data->>%L, ''''))::numeric::int::boolean as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        else format('r.data->>%L as %I', split_part(c, ':', 1), split_part(c, ':', 1)) end, ', ')
      into cols from jsonb_array_elements_text(spec->t) c;
    -- drop first: columns change as the forms change, and "create or replace" can't reorder them
    execute format('drop view if exists public.%I cascade', t);
    execute format('drop view if exists public.%I cascade', t || '_all');
    execute format('create or replace view public.%I with (security_invoker = on) as select r.id as uuid, r.parent_id as parent_uuid, pv.sitename, pv.excavation_uuid, pv.level_uuid, %s, r.data->>''_status'' as record_status, r.created_by, r.created_at, r.updated_by, r.updated_at from public.records r join public.v_provenience pv on pv.id = r.id where r.tbl = %L and not r.deleted', t || '_all', cols, t);
    execute format('create or replace view public.%I with (security_invoker = on) as select * from public.%I where coalesce(record_status, ''complete'') <> ''draft''', t, t || '_all');
  end loop;
end $do$;

-- ---------- unit geometry for QGIS ----------
-- Subunit pieces are stored in metres on the unit's own grid (x east, y north of the unit datum);
-- this turns them into real polygons using the datum's UTM position and the unit azimuth.
create or replace function public.unit_xy(e0 float8, n0 float8, az float8, x float8, y float8)
returns geometry language sql immutable as $f$
  select st_makepoint(e0 + x * cos(radians(az)) + y * sin(radians(az)), n0 - x * sin(radians(az)) + y * cos(radians(az)))
$f$;
alter function public.unit_xy(float8, float8, float8, float8, float8) set search_path = public, extensions;
drop view if exists public.subunits_poly cascade;
create or replace view public.subunits_poly with (security_invoker = on) as
select s.id as uuid, e.id as excavation_uuid, st.data->>'sitename' as sitename, e.data->>'excavation_name' as excavation_name,
  s.data->>'letter' as letter, s.data->>'size_label' as size_label, nullif(s.data->>'area_m2','')::numeric as area_m2,
  st_multi(st_union(st_makepolygon(st_makeline(array[
    public.unit_xy(v.e0, v.n0, v.az, v.px, v.py), public.unit_xy(v.e0, v.n0, v.az, v.px + v.pw, v.py),
    public.unit_xy(v.e0, v.n0, v.az, v.px + v.pw, v.py + v.ph), public.unit_xy(v.e0, v.n0, v.az, v.px, v.py + v.ph),
    public.unit_xy(v.e0, v.n0, v.az, v.px, v.py)]))))::geometry(MultiPolygon) as geom_raw
from public.records s
join public.records e on e.id = s.parent_id
left join public.records st on st.id = s.site_id
cross join lateral jsonb_array_elements(case when jsonb_typeof(s.data->'parts') = 'array' then s.data->'parts' else '[]'::jsonb end) p
cross join lateral (select (e.data->>'utme')::float8 as e0, (e.data->>'utmn')::float8 as n0, coalesce(nullif(e.data->>'azimuth','')::float8, 0) as az,
  (p->>'x')::float8 as px, (p->>'y')::float8 as py, (p->>'w')::float8 as pw, (p->>'h')::float8 as ph) v
where s.tbl = 'subunits' and not s.deleted and not e.deleted and nullif(e.data->>'utme','') is not null
group by s.id, e.id, st.data, e.data, s.data;
-- UTM zone 15N (all of Kisatchie); WGS84 frame from the device/Emlid
create or replace view public.subunits_utm15 with (security_invoker = on) as
select uuid, excavation_uuid, sitename, excavation_name, letter, size_label, area_m2, st_setsrid(geom_raw, 32615)::geometry(MultiPolygon, 32615) as geom
from public.subunits_poly;
drop view if exists public.mappoints_pts cascade;
create or replace view public.mappoints_pts with (security_invoker = on) as
select m.*, st_setsrid(st_makepoint(m.lon, m.lat), 4326)::geometry(Point, 4326) as geom
from (select r.id as uuid, r.parent_id as excavation_uuid, r.data->>'kind' as kind, r.data->>'label' as label, r.data->>'corner' as corner,
  nullif(r.data->>'lat','')::float8 as lat, nullif(r.data->>'lon','')::float8 as lon, nullif(r.data->>'gps_acc_m','')::numeric as gps_acc_m,
  r.data->>'gps_time' as gps_time, r.created_by, r.created_at
  from public.records r where r.tbl = 'mappoints' and not r.deleted) m
where m.lat is not null;

-- point layer for QGIS (complete excavations with a GPS capture); add as a PostGIS layer
drop view if exists public.excavations_pts cascade;
create or replace view public.excavations_pts with (security_invoker = on) as
select e.*, st_setsrid(st_makepoint(e.lon, e.lat), 4326)::geometry(Point, 4326) as geom
from public.excavations_all e where e.lat is not null;

-- sites and survey areas with a GPS point
drop view if exists public.sites_pts cascade;
create or replace view public.sites_pts with (security_invoker = on) as
select s.*, st_setsrid(st_makepoint(s.lon, s.lat), 4326)::geometry(Point, 4326) as geom
from public.sites_all s where s.lat is not null;

-- planned (not yet dug) survey STPs at their target points, UTM 15N
drop view if exists public.planned_stps_pts cascade;
create or replace view public.planned_stps_pts with (security_invoker = on) as
select e.uuid, e.sitename, e.excavation_name, e.transect, e.excavationid, e.target_e, e.target_n,
  st_setsrid(st_makepoint(e.target_e, e.target_n), 32615)::geometry(Point, 32615) as geom
from public.excavations_all e where coalesce(e.planned, 0) = 1 and e.target_e is not null;

create schema if not exists test;
grant usage on schema test to authenticated;
-- ---------- TEST-mode views (schema test) ----------
drop view if exists test.v_provenience cascade;
create or replace view test.v_provenience with (security_invoker = on) as
select r.id, r.tbl, s.data->>'sitename' as sitename,
  coalesce(case when r.tbl='excavations' then r.id end, case when p.tbl='excavations' then p.id end, case when gp.tbl='excavations' then gp.id end) as excavation_uuid,
  case when r.tbl='levels' then r.id when p.tbl='levels' then p.id end as level_uuid
from public.records_test r
left join public.records_test s on s.id = r.site_id
left join public.records_test p on p.id = r.parent_id
left join public.records_test gp on gp.id = p.parent_id;

-- One view per record type, built from this column list (name:type, t=text n=number i=integer b=yes/no).
-- <type>_all includes everything on the server; <type> leaves out anything not finished.
do $do$
declare spec jsonb := '{"sites":["record_kind:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","district:t","site_name:t","temp_name:t","requested_by:t","parish:t","usgsquad:t","site_code:t","project:t","notes:t","inv_status:t","inv_closed_on:t","inv_closed_by:t","inv_summary:t","inv_close_reason:t","quad_code:t","old_code:t","found_by:t","found_count:i"],"excavations":["excavation_type:t","excavation_name:t","seq:i","excavationid:t","transect:t","date:t","crew:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","datum_desc:t","datum_ht_cm:n","datum_elev:n","azimuth:n","positive:b","depthcm:n","depthsterile:n","strata:i","lengthcm:n","widthcm:n","number_of_eu:t","feature:b","dateablematerial:b","not_excavated_reason:t","photos:t","plan_drawing_1:t","profile_drawing_1:t","comments:t","target_e:n","target_n:n","planned:i","target_zone:i","new_site_name:t","site_decision:t","old_excavationid:t","sterile_override:t"],"levels":["excavation_unit:t","levelno:i","levelid:t","top_nw:n","bot_nw:n","top_ne:n","bot_ne:n","top_sw:n","bot_sw:n","top_se:n","bot_se:n","top_c:n","bot_c:n","top_cm:n","excdepth:n","bgscm:n","volume_l:t","excavation_method:t","screen:t","soil_change:b","munsell:t","munsell2:t","soil_texture:t","artifacts:b","field_count:i","feature:b","special_find:b","special_find_desc:t","terminal_level:b","notes:t","soil_sample:b","carbon_sample:b","close_override:t","old_levelid:t"],"bags":["qr:t","bag_no:t","contents:t","field_count:i","date:t","notes:t","lot:t","wall:t"],"features":["featurnumbersite:i","feature_type:t","feature_type_other:t","excavation_unit:t","levelno:i","depth_bgs:n","bottom_bgs:n","length_cm:n","width_cm:n","munsell:t","cultural:t","soil_sample_taken:b","carbon_sample:b","drawn:t","drawing:t","photo:t","description:t","level_id:t","views:t"],"samples":["sample_type:t","sample_number:i","excavation_unit:t","levelno:i","depth:n","lower_bgs:n","material:t","collection:t","volume_l:n","weight:n","feature_no:i","context:t","lab:t","notes:t","qr:t","catalogno:t","sample_context:t","c14_sent:t","c14_lab_no:t","c14_material_dated:t","c14_age:n","c14_sd:n","d13c:n","cal_ranges:t"],"tabulation":["labtech:t","primaryflakect:i","primaryfakewghtg:n","secondaryflakect:i","secondaryflakwght:n","tertiaryflakect:i","tertiaryflakwght:n","shatter:i","shatterwght:n","utlzdflkct:i","utlzdflkwgt:n","corecnt:i","corwght:n","tstcobblect:i","tstcobblewght:n","diagnosticlithicsct:i","diagnosticlithicswght:n","fcrcount:i","fcrwght:n","grndstnct:i","grndstnwght:n","plainsherdct:i","plainsherdwght:n","plnsherdrimct:i","plnsherdrimwght:n","decsherdct:i","decsherdwght:n","decsherdrimct:i","decsherdrimwght:n","diagnosticcermct:i","diagnosticceramwght:n","historicct:i","historicwght:n","debitage_count:t","artifact_count:t","artifactwght:t","notes:t","sandtsherd:i","sandtsherdwght:n","grogtsherd:i","grogtsherdwght:n","shelltsherd:i","shelltsherdwght:n","bonetsherd:i","bonetsherdwght:n","othertsherd:i","othertsherdwght:n"],"lithic_tools":["catalogno:i","labtech:t","tool_type:t","point_type:t","portion:t","material_class:t","sourcing_basis:t","cnt:i","wt:n","mlen:n","maxwid:n","maxthk:n","bladelen:n","bladewid:n","haftlen:n","neckwid:n","neckhgt:n","basewid:n","shoulder2corner:n","flaking_style:t","shoulder:t","stem:t","base:t","notching:t","thinning:t","basal_thinning:b","edge_shape:t","cortex_stage:t","retpcnt:t","color1:t","color2:t","patina:b","heat:b","usewear:b","excavator_damage:b","photo:t","discarded:b","missing:b","comments:t"],"prehistoric_ceramics":["catalogno:i","labtech:t","type_name:t","sherd_type:t","vessel_class:t","cnt:i","wt:n","temper:t","decoration1:t","decoration2:t","paste_color:t","firing_technique:t","completeness:t","condition:t","lip_type:t","orifice_diameter:n","polished:b","excavator_damage:b","discarded:b","missing:b","comments:t"],"exotic_lithics":["tooltype:t","raw_material:t","sourcing_basis:t","heat:b","cnt:i","weight:n","color:t","notes:t"],"ground_stone":["catalog_number:i","artifact_type:t","raw_material:t","texture:t","length:n","width:n","thickness:n","weight:n","photo:t","notes:t"],"historic_artifacts":["catalogn:i","material:t","artifact_type:t","color_1:t","decoration_type:t","cnt:i","weight:n","length:n","width:n","date:t","notes:t"],"flotation":["volomel:n","primaryflakect:i","primaryflakewgt:n","secondaryflakect:i","seconaryflakewgt:n","tertiaryflakect:i","tertiaryflakwgt:n","microlithct:i","microlithwgt:n","shatterct:i","shatterwgt:n","fcrct:i","fcrwgt:n","pottery:i","potterywght:n","sent_for_analysis:b","notes:t"],"subunits":["letter:t","surf_nw:n","surf_ne:n","surf_sw:n","surf_se:n","surf_c:n","parts:t","size_label:t","area_m2:t","opened:t","reason:t","notes:t"],"surffeatures":["sf_no:i","sf_type:t","sf_type_other:t","material:t","condition:t","length_m:n","width_m:n","height_m:n","shape:t","outline_n:i","outline_len_m:n","outline_area_m2:n","excavated_as:t","photo:t","description:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","outline_src:t"],"mappoints":["kind:t","label:t","corner:t","lat:n","lon:n","utme:n","utmn:n","utmzone:i","gps_acc_m:n","gps_n:i","gps_source:t","gps_entry:t","gps_time:t","datum:t","elev_m:n","notes:t","local_x:n","local_y:n"],"boxes":["qr:t","box_no:t","location:t","notes:t","box_kind:t","contents_desc:t","packed_by:t","packed_date:t"],"custody":["item_qr:t","item_kind:t","action:t","to_person:t","from_person:t","location:t","box_qr:t","time:t","notes:t"],"daychecks":["date:t","checked_by:t","sites:t","boxes:t","expected_n:i","scanned_n:i","missing_n:i","extra_n:i","notes:t"],"photos":["kind:t","caption:t","path:t","taken_at:t","width:i","height:i","bytes:i"],"historic_tabulation":["labtech:t","plainwhitect:i","plainwhitewght:n","decwhitect:i","decwhitewght:n","pearlwarect:i","pearlwarewght:n","annularwarect:i","annularwarewght:n","handpaintwrct:i","handpaintwrwght:n","transferwrct:i","transferwrwght:n","porcelainct:i","porcelainwght:n","stonewarect:i","stonewarewght:n","otherceramct:i","otherceramwght:n","clearglassct:i","clearglasswght:n","clearglassbottlect:i","clearglassbottwght:n","aquaglassect:i","aquaglasswght:n","greenglassct:i","greenglasswght:n","amberglassct:i","amberglasswght:n","oliveglassct:i","oliveglasswght:n","otherglassct:i","otherglasswght:n","wirenailct:i","wirenailwght:n","cutnailct:i","cutnailwght:n","uidironct:i","uidironwght:n","staplect:i","staplewght:n","othermetalct:i","othermetalwght:n","brickct:i","brickwght:n","cecbuttonct:i","cecbuttonwght:n","leatherct:i","leatherwght:n","bonect:i","bonewght:n","otherhistct:i","otherhistwght:n","hist_count:t","hist_wght:t","notes:t"]}'; t text; cols text;
begin
  for t in select jsonb_object_keys(spec) loop
    select string_agg(case split_part(c, ':', 2)
        when 'i' then format('nullif(r.data->>%L, '''')::numeric::int as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        when 'n' then format('nullif(r.data->>%L, '''')::numeric as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        when 'b' then format('(nullif(r.data->>%L, ''''))::numeric::int::boolean as %I', split_part(c, ':', 1), split_part(c, ':', 1))
        else format('r.data->>%L as %I', split_part(c, ':', 1), split_part(c, ':', 1)) end, ', ')
      into cols from jsonb_array_elements_text(spec->t) c;
    -- drop first: columns change as the forms change, and "create or replace" can't reorder them
    execute format('drop view if exists test.%I cascade', t);
    execute format('drop view if exists test.%I cascade', t || '_all');
    execute format('create or replace view test.%I with (security_invoker = on) as select r.id as uuid, r.parent_id as parent_uuid, pv.sitename, pv.excavation_uuid, pv.level_uuid, %s, r.data->>''_status'' as record_status, r.created_by, r.created_at, r.updated_by, r.updated_at from public.records_test r join test.v_provenience pv on pv.id = r.id where r.tbl = %L and not r.deleted', t || '_all', cols, t);
    execute format('create or replace view test.%I with (security_invoker = on) as select * from test.%I where coalesce(record_status, ''complete'') <> ''draft''', t, t || '_all');
  end loop;
end $do$;

-- ---------- unit geometry for QGIS ----------
-- Subunit pieces are stored in metres on the unit's own grid (x east, y north of the unit datum);
-- this turns them into real polygons using the datum's UTM position and the unit azimuth.
drop view if exists test.subunits_poly cascade;
create or replace view test.subunits_poly with (security_invoker = on) as
select s.id as uuid, e.id as excavation_uuid, st.data->>'sitename' as sitename, e.data->>'excavation_name' as excavation_name,
  s.data->>'letter' as letter, s.data->>'size_label' as size_label, nullif(s.data->>'area_m2','')::numeric as area_m2,
  st_multi(st_union(st_makepolygon(st_makeline(array[
    public.unit_xy(v.e0, v.n0, v.az, v.px, v.py), public.unit_xy(v.e0, v.n0, v.az, v.px + v.pw, v.py),
    public.unit_xy(v.e0, v.n0, v.az, v.px + v.pw, v.py + v.ph), public.unit_xy(v.e0, v.n0, v.az, v.px, v.py + v.ph),
    public.unit_xy(v.e0, v.n0, v.az, v.px, v.py)]))))::geometry(MultiPolygon) as geom_raw
from public.records_test s
join public.records_test e on e.id = s.parent_id
left join public.records_test st on st.id = s.site_id
cross join lateral jsonb_array_elements(case when jsonb_typeof(s.data->'parts') = 'array' then s.data->'parts' else '[]'::jsonb end) p
cross join lateral (select (e.data->>'utme')::float8 as e0, (e.data->>'utmn')::float8 as n0, coalesce(nullif(e.data->>'azimuth','')::float8, 0) as az,
  (p->>'x')::float8 as px, (p->>'y')::float8 as py, (p->>'w')::float8 as pw, (p->>'h')::float8 as ph) v
where s.tbl = 'subunits' and not s.deleted and not e.deleted and nullif(e.data->>'utme','') is not null
group by s.id, e.id, st.data, e.data, s.data;
-- UTM zone 15N (all of Kisatchie); WGS84 frame from the device/Emlid
create or replace view test.subunits_utm15 with (security_invoker = on) as
select uuid, excavation_uuid, sitename, excavation_name, letter, size_label, area_m2, st_setsrid(geom_raw, 32615)::geometry(MultiPolygon, 32615) as geom
from test.subunits_poly;
drop view if exists test.mappoints_pts cascade;
create or replace view test.mappoints_pts with (security_invoker = on) as
select m.*, st_setsrid(st_makepoint(m.lon, m.lat), 4326)::geometry(Point, 4326) as geom
from (select r.id as uuid, r.parent_id as excavation_uuid, r.data->>'kind' as kind, r.data->>'label' as label, r.data->>'corner' as corner,
  nullif(r.data->>'lat','')::float8 as lat, nullif(r.data->>'lon','')::float8 as lon, nullif(r.data->>'gps_acc_m','')::numeric as gps_acc_m,
  r.data->>'gps_time' as gps_time, r.created_by, r.created_at
  from public.records_test r where r.tbl = 'mappoints' and not r.deleted) m
where m.lat is not null;

-- point layer for QGIS (complete excavations with a GPS capture); add as a PostGIS layer
drop view if exists test.excavations_pts cascade;
create or replace view test.excavations_pts with (security_invoker = on) as
select e.*, st_setsrid(st_makepoint(e.lon, e.lat), 4326)::geometry(Point, 4326) as geom
from test.excavations_all e where e.lat is not null;

-- sites and survey areas with a GPS point
drop view if exists test.sites_pts cascade;
create or replace view test.sites_pts with (security_invoker = on) as
select s.*, st_setsrid(st_makepoint(s.lon, s.lat), 4326)::geometry(Point, 4326) as geom
from test.sites_all s where s.lat is not null;

-- planned (not yet dug) survey STPs at their target points, UTM 15N
drop view if exists test.planned_stps_pts cascade;
create or replace view test.planned_stps_pts with (security_invoker = on) as
select e.uuid, e.sitename, e.excavation_name, e.transect, e.excavationid, e.target_e, e.target_n,
  st_setsrid(st_makepoint(e.target_e, e.target_n), 32615)::geometry(Point, 32615) as geom
from test.excavations_all e where coalesce(e.planned, 0) = 1 and e.target_e is not null;

grant select on all tables in schema test to authenticated;
commit;
