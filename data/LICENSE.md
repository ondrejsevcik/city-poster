# City data licence

The files in this directory are extracts of [OpenStreetMap](https://www.openstreetmap.org)
data, © OpenStreetMap contributors, and are licensed under the
[Open Data Commons Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

They were downloaded through the Overpass API and reduced by `src/compact.js`
(coordinates rounded to 6 decimals, non-rendering tags removed). If you
redistribute them, or a database derived from them, it must stay under the
ODbL. Posters rendered from them must credit "© OpenStreetMap contributors",
which the renderer does by default.

See <https://www.openstreetmap.org/copyright> for details.

## Terrain contours

The contour lines in `innsbruck-austria.json.gz` (elements tagged `contour`) do
not come from OpenStreetMap. They were produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus
Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European
Union and ESA; all rights reserved.

The organisations in charge of the Copernicus programme by law or by delegation
do not incur any liability for any use of the Copernicus WorldDEM-30.

Posters that show contours carry this credit by default. Keep it, and pass both
notices on if you redistribute the data. The terms are in the
[Copernicus DEM licence](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM).

The code in this repository is MIT-licensed separately; see `../LICENSE`.
