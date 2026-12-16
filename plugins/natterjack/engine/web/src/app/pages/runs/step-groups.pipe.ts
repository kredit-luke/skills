import { Pipe, PipeTransform } from '@angular/core';
import { groupSteps, type ThreadItem, type ViewItem } from '../../runs/thread';

/** Pure, so a list is grouped once per new array (buildThread makes one per update), not on every check. */
@Pipe({ name: 'stepGroups' })
export class StepGroupsPipe implements PipeTransform {
  transform(items: readonly ThreadItem[]): ViewItem[] { return groupSteps(items); }
}
